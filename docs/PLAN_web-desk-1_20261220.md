# Web desk, part 1: shared code and the review page. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner signs in at `/desk/`, sees tonight's review, fixes punches and expenses in place, drafts invoices and undoes agent changes.

**Architecture:** The reading, pricing and drafting code inside the MCP function moves to `packages/client`, which takes any Supabase client. The MCP function and a static React app (`apps/desk`) both call it. The database stays the judge of every write.

**Tech Stack:** TypeScript, React, Vite 7, Vitest 3.2, `@supabase/supabase-js` 2, `@tanstack/react-query` 5, Testing Library with jsdom, Playwright (Chromium).

**Spec:** [DESIGN_web-desk_20261220.md](DESIGN_web-desk_20261220.md)

**Parts 2 (billing, PDFs) and 3 (other screens)** get their own plans when this one lands. Left for part 2: `delivered_at` and its "issued, not sent" item, opening a draft, and showing odd-punch flags on a draft's lines (a drafted punch is already locked, so the review page can't offer to fix it).

## Global Constraints

- Work on branch `web-desk-1`. Stage by explicit path. The repo is SHA-256, so any new workflow checks out by hand as `ci.yml` does.
- `packages/*` use relative imports with `.ts` extensions and no npm imports, so Deno, Vite and Node load them as is. `packages/client` may import `packages/domain`; never the reverse.
- MCP tool results don't change, except totals that were cut off at 1,000 rows.
- Every business write goes through `apply_changes`, one call per save.
- Odd-punch limits: longer than 14 hours; 10 hours or longer with no break. Both use hours net of breaks.
- "Today" and typed times are in the company's time zone, never the browser's.
- Server text is rendered as text. No `dangerouslySetInnerHTML`.
- Show the worker's name only when the company has more than one member. Never filter to the signed-in user.
- Run the CLI as `pnpm exec supabase`, never `npx supabase`. If the local function doesn't see new files, `pnpm exec supabase stop` then `pnpm db:start`.

## Review Focus

1. **More than 1,000 unbilled punches:** totals include all of them. (Task 2)
2. **The browser is in another time zone:** the day, the clock-out shown and an edited time are all the company's. (Tasks 3, 6)
3. **The server hasn't had this update yet:** the desk says to rerun the installer, not a raw database error. (Task 5)
4. **The owner edits a punch an agent has since put on an invoice:** the refusal's reason shows, and what they typed stays in the form. (Task 6)
5. **The emailed sign-in expires while the page is open overnight:** the desk returns to sign-in, then to the same page. (Task 5)

## Files

| File | Responsibility |
|---|---|
| `packages/domain/src/punchFlags.ts` | Which punches look wrong |
| `packages/client/src/context.ts` | `Ctx`, refusals, `must`, `all`, `apply`, times, money, rates |
| `packages/client/src/work.ts` | Punch pricing, unbilled totals |
| `packages/client/src/drafts.ts` | Billable lines, totals, making an invoice draft |
| `packages/client/src/history.ts` | Changes grouped by request |
| `packages/client/src/review.ts` | The four blocks of the review page |
| `packages/client/src/edits.ts` | Turning an edited punch or expense into changes |
| `supabase/migrations/20261220000011_time_ok.sql` | `punches.time_ok_at` |
| `apps/desk/src/server.ts` | Which server, from the address |
| `apps/desk/src/session.tsx` | Client, sign-in, company |
| `apps/desk/src/shell.tsx` | Menu, layout, errors |
| `apps/desk/src/review/*.tsx` | The page, one file per block, plus the two editors |

---

### Task 1: Odd punches

**Files:**
- Create: `packages/domain/src/punchFlags.ts`, `supabase/migrations/20261220000011_time_ok.sql`
- Modify: `packages/domain/src/index.ts`
- Test: `packages/domain/test/punchFlags.test.ts`, `tests/db/time-ok.test.ts`

**Interfaces:**
- Produces:
```ts
export type PunchFlag = 'running' | 'long' | 'no_break' | 'overlap';
export interface FlaggablePunch extends PunchLike { id: string; userId: string; timeOk: boolean }
export const LONG_PUNCH_HOURS = 14;
export const NO_BREAK_HOURS = 10;
export function punchFlags(p: FlaggablePunch, others: readonly FlaggablePunch[], now: Date, timeZone: string): PunchFlag[];
```
- Produces: column `punches.time_ok_at timestamptz`.

- [ ] **Step 1: Write the failing unit tests**, zone `America/Los_Angeles`, one `it` per line:
  - 14.00 h with a break gives `[]`; 14.01 h gives `['long']`.
  - 10.00 h with no break gives `['no_break']`; 9.99 h gives `[]`; 10 h net with a 30-minute break gives `[]`.
  - 15 h with no break gives `['long']` only.
  - Open since yesterday 08:00 gives `['running']`; open since 08:00 today gives `[]`.
  - Open since 23:00 local, checked at 23:30 local (already the next day in UTC), gives `[]`.
  - 08:00-12:00 and 11:00-15:00 by the same user gives `['overlap']` on both; by different users gives `[]`; 08:00-12:00 and 12:00-15:00 gives `[]`.
  - An overlap where either punch has `timeOk` gives `[]` on both.
  - `timeOk` on an 11 h punch with no break gives `[]`; `timeOk` on a punch open since yesterday still gives `['running']`.
- [ ] **Step 2:** Run `pnpm vitest run packages/domain/test/punchFlags.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `punchFlags`.** Use `punchHours` and `localDateKey`. An open punch ends at `now` when checking overlaps.
- [ ] **Step 4:** Run it again. Expected: PASS.
- [ ] **Step 5: Write the failing database tests** with `world()` and `finishedPunch()`:
  - Setting `time_ok_at`, then changing `notes`, keeps it.
  - Changing `start_at` or `end_at` makes it null.
  - Setting `time_ok_at` and `end_at` in one update keeps the new `time_ok_at`.
  - Setting it on a punch that is on an issued invoice fails with `billing_locked`.
- [ ] **Step 6: Write the migration:** the column, and a `before update` trigger that clears `time_ok_at` when a time changed and `time_ok_at` itself didn't.
- [ ] **Step 7:** Run `pnpm exec supabase migration up --local && pnpm test:db`. Expected: PASS, old tests included.
- [ ] **Step 8:** Commit: `Flag punches that look wrong, and remember the ones the owner confirmed`.

### Task 2: `packages/client`, shared with the MCP function

**Files:**
- Create: `packages/client/package.json` (`@open-construction/client`, shaped like domain's), `packages/client/tsconfig.json`, `packages/client/src/{index,context,work,drafts,history}.ts`
- Modify: `supabase/functions/mcp/context.ts` (keeps only the zod input pieces, `range`, `paged`, `like`, and re-exports the rest), `supabase/functions/mcp/tools/{business,customers,money,schedule,time}.ts`, `package.json` (`typecheck` gains `tsc -p packages/client`)
- Delete: `supabase/functions/mcp/work.ts`
- Test: `tests/mcp/client.test.ts`

**Interfaces:**
- Produces, moved with today's behavior unless noted:
```ts
// context.ts
export interface Db { from(table: string): any; rpc(fn: string, args?: Record<string, unknown>): any }
export interface Ctx { db: Db; company: Company; userId: string; now: Date }
export class Refusal extends Error { code: string; hint?: string }   // was ToolError; mcp/context.ts re-exports it as ToolError
export function all<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]>;
// Level, RANK, Company, Row, Op, OpResult, fromPg, must, apply, local, today, when, dayStart, dayAfter, money, moneyText, rateFor

// work.ts: PUNCH_COLUMNS, asPunch, hoursOf, jobsWithRates, Priced, Unbilled, unbilledByJob

// drafts.ts: Kind, DOC_TABLES (was T), billableLines, lineRow, customLineRow (was custom), totalsFor, companyTax
export interface InvoiceDraftInput {
  jobId: string; from?: string; to?: string; includeTime?: boolean; includeExpenses?: boolean;
  timeIds?: string[]; expenseIds?: string[];
  extraLines?: { description: string; amount: number; hours?: number; date?: string }[];
  notes?: string; showPaymentMethods?: boolean;
}
export function createInvoiceDraft(ctx: Ctx, input: InvoiceDraftInput): Promise<{ id: string; skippedOpen: number }>;

// history.ts
export interface Change { eventId: number; table: string; recordId: string; action: 'insert' | 'update' | 'delete'; label: string; fields: Record<string, { from: unknown; to: unknown }> }
export interface ChangeRequest { request: number; undoId: number; at: string; by: string; undone: boolean; changes: Change[] }
export function changeRequests(ctx: Ctx, opts: { from: Date; to: Date; agentsOnly: boolean }): Promise<ChangeRequest[]>;
export function undo(ctx: Ctx, undoId: number): Promise<void>;
```

- [ ] **Step 1: Write the failing tests** in `tests/mcp/client.test.ts`. Use `owner()` and `connect()` from the helpers, and a `supabase-js` client carrying the owner's token. Add `@supabase/supabase-js` as a root dev dependency.
  - **Past the cap:** insert 1,200 one-hour unbilled punches on one $50 job in batches of 400. `unbilledByJob(ctx)` gives `hours: 1200, amount: 60000`. The agent's `get_money_summary` gives the same `unbilled.total`.
  - **Draft:** `createInvoiceDraft` for a job with a 7.5 h punch at $50 and an $84 expense makes a draft with total 459 and two lines; the punch is then `billed`.
  - **Requests:** an agent's `record_time` with two entries and a break comes back as one `ChangeRequest` with three changes and the agent's name in `by`. After `undo`, the same request reads `undone: true` and the punches are gone.
- [ ] **Step 2:** Run `pnpm vitest run --config tests/mcp/vitest.config.ts tests/mcp/client.test.ts`. Expected: FAIL, package missing.
- [ ] **Step 3: Move the code.** `all` reads pages of 1,000 until a short one, and each paged query adds `.order('id')` last so pages don't shift. Use it in `unbilledByJob`, `billableLines`, `changeRequests` and the sums in `get_money_summary`. `jobsWithRates` looks ids up 100 at a time to keep URLs short. `label` is the row's own name: `name`, `text`, `title`, `merchant` or `description`, else its time, else `''`.
- [ ] **Step 4: Point the MCP tools at it.** `create_invoice_draft` calls `createInvoiceDraft`, then `documentOut`. `list_changes` keeps its per-row output and shares the field diff.
- [ ] **Step 5:** Run `pnpm typecheck && pnpm test && pnpm test:mcp`. Expected: PASS, with no edits to existing MCP tests.
- [ ] **Step 6:** Commit: `Share the reading, pricing and drafting code; count unbilled work past 1,000 rows`.

### Task 3: The review data

**Files:**
- Create: `packages/client/src/review.ts`
- Modify: `packages/client/src/index.ts`, `packages/client/src/work.ts`
- Test: `tests/mcp/review.test.ts`

**Interfaces:**
- Consumes: Tasks 1 and 2.
- Produces:
```ts
export interface PunchView {
  id: string; jobId: string; jobName: string; noJob: boolean; customer: string | null;
  worker: string | null;               // null when the company has one member
  startAt: string; endAt: string | null; hours: number;
  breaks: { id: string; startAt: string; endAt: string | null; note: string | null }[];
  notes: string | null; billing: 'unbilled' | 'billed' | 'paid';
}
export interface ExpenseView { id: string; jobId: string; jobName: string; amount: number; merchant: string | null; description: string | null; spentAt: string; billing: 'unbilled' | 'billed' | 'paid'; hasReceipt: boolean }
export type Reason = PunchFlag | 'auto_clock_out' | 'no_job';
export type NeedsItem =
  | { kind: 'punch'; punch: PunchView; reasons: Reason[]; attentionId: string | null; canConfirm: boolean }
  | { kind: 'attention'; id: string; title: string; body: string | null; urgent: boolean }
  | { kind: 'rate'; jobId: string; jobName: string; hours: number };
export function needsYou(ctx: Ctx): Promise<NeedsItem[]>;
export function dayWork(ctx: Ctx, day: string): Promise<{ punches: PunchView[]; expenses: ExpenseView[]; hours: number; jobs: number; spent: number }>;
export interface DraftView { kind: Kind; id: string; title: string; total: number }
export function readyToBill(ctx: Ctx): Promise<{ jobs: Unbilled[]; drafts: DraftView[] }>;
export function confirmPunch(ctx: Ctx, item: Extract<NeedsItem, { kind: 'punch' }>): Promise<void>;
export function finishAttention(ctx: Ctx, id: string): Promise<void>;
export function setJobRate(ctx: Ctx, jobId: string, rate: number): Promise<void>;
```

- [ ] **Step 1: Write the failing tests:**
  - An automatic clock-out on an 11.5 h punch with no break is **one** item with reasons `['auto_clock_out', 'no_break']`. After `confirmPunch` the list is empty, the attention item is resolved and `time_ok_at` is set.
  - A punch on a `system` job gives reason `no_job` and `canConfirm: false`. A punch open since yesterday also can't be confirmed.
  - Unbilled time on a job with no rate anywhere gives one `rate` item with its hours. After `setJobRate(…, 50)` it's gone and the job appears in `readyToBill` with the right amount.
  - A web booking gives an `attention` item, and `finishAttention` removes it. An item whose `expires_at` has passed isn't listed.
  - An odd punch from three weeks ago is listed. A billed one isn't, but an unbilled punch overlapping a billed one is.
  - `dayWork` for 2026-12-10 in `America/Los_Angeles` includes a punch at `2026-12-11T06:00Z` and leaves out one at `2026-12-11T09:00Z`. With 7.5 h over two jobs and $84 spent it gives `hours: 7.5, jobs: 2, spent: 84`.
  - `readyToBill` leaves out the `system` job, sorts largest first, and lists a draft invoice and a draft report.
  - With a second member in the company, `worker` is their display name; with one member it's null.
- [ ] **Step 2:** Run `pnpm vitest run --config tests/mcp/vitest.config.ts tests/mcp/review.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Order: automatic clock-outs, other urgent items, punches oldest first, normal attention, rates. `canConfirm` is false with `running` or `no_job`. `confirmPunch` sets `time_ok_at` first, then resolves the attention item, so a failure between them leaves the item on the list. For overlaps, also load billed and paid punches that end after the earliest unbilled start. Adding what `readyToBill` needs to `work.ts` must not change `unbilledByJob`'s output.
- [ ] **Step 4:** Run it again, then `pnpm test:mcp`. Expected: PASS.
- [ ] **Step 5:** Commit: `Work out what needs the owner tonight`.

### Task 4: Saving an edit

**Files:**
- Create: `packages/client/src/edits.ts`
- Modify: `packages/client/src/index.ts`
- Test: `packages/client/test/edits.test.ts` (plus `test/tsconfig.json`, added to `typecheck`)

**Interfaces:**
- Consumes: `PunchView`, `ExpenseView`, `Op`, `Refusal`.
- Produces (times are `YYYY-MM-DDTHH:mm` in company time, which is what a `datetime-local` input holds):
```ts
export interface PunchEdit { jobId: string; start: string; end: string; notes: string; breaks: { id?: string; start: string; end: string }[] }
export interface ExpenseEdit { jobId: string; amount: string; merchant: string; description: string; date: string }
export function punchForm(p: PunchView, timeZone: string): PunchEdit;
export function punchOps(p: PunchView, edit: PunchEdit, timeZone: string): Op[];      // [] when nothing changed
export function expenseForm(e: ExpenseView, company: Company): ExpenseEdit;
export function expenseOps(e: ExpenseView, edit: ExpenseEdit, company: Company): Op[];
```

- [ ] **Step 1: Write the failing tests:**
  - `punchOps(p, punchForm(p, tz), tz)` is `[]`, including for a punch whose stored times have seconds.
  - Changing only the end gives one `punches` update with exactly `end_at`, `status: 'clocked-out'` and `end_source: 'manual'`.
  - Moving to another job updates `job_id` and every other field stays out of the set.
  - An added break is an insert, a removed one a delete, a changed one an update, all in one list.
  - End before start throws `Refusal` with code `invalid` and message `The end is before the start.` A break outside the punch throws `A break is outside the punch.` A break with no end on a finished punch throws `A break has no end.`
  - An empty end on a running punch is allowed; emptying the end of a finished one throws `A finished punch needs an end.`
  - `expenseOps` reads `"1.234,50"` as 1234.5 for EUR. `"0"` and `"abc"` throw `Enter an amount above zero.`
  - Changing only an expense's merchant doesn't touch `spent_at`.
- [ ] **Step 2:** Run `pnpm test`. Expected: FAIL.
- [ ] **Step 3: Implement.** Compare against the form built from the record, field by field, so a minute-level input never rewrites stored seconds.
- [ ] **Step 4:** Run `pnpm test && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `Turn an edited punch or expense into one saved change`.

### Task 5: The desk opens and signs in

**Files:**
- Create: `apps/desk/{package.json,tsconfig.json,vite.config.ts,index.html}`, `apps/desk/src/{main.tsx,server.ts,session.tsx,shell.tsx,errors.ts,styles.css}`
- Modify: `pnpm-workspace.yaml` (`apps/desk`), `package.json` (`desk:dev`, `desk:build`, `test:desk`; `typecheck`; Vitest to ^3.2), `apps/web/serve.mjs`, `.gitignore`
- Test: `apps/desk/test/{server,session,errors}.test.ts(x)`

**Interfaces:**
- Consumes: `Ctx`, `Refusal`, `Company` from `packages/client`.
- Produces:
```ts
// server.ts
export interface ServerRef { url: string; key: string; host: string }
export function parseHash(hash: string): { server: ServerRef | null; screen: string };
export function findServer(): Promise<ServerRef | null>;   // the address, then ../config.json, then the last one used
// session.tsx
export function useCtx(): () => Ctx;                       // a fresh `now` on each call
export function SessionProvider(props: { server: ServerRef; children: ReactNode }): ReactNode;
// errors.ts
export function explain(err: unknown): { message: string; hint?: string };
```

- [ ] **Step 1: Write the failing tests:**
  - `parseHash('#/s/abc.supabase.co/sb_publishable_x/review')` gives `https://abc.supabase.co`, that key and `review`. Host `127.0.0.1:54321` gives `http://`. `''` and `'#/review'` give a null server. No screen means `review`.
  - With no server found, the page reads `Open the desk from the link your installer printed.`
  - Sign-in asks for a code with `shouldCreateUser: false`. An unknown email reads `No business on this server uses that email. Enter the owner’s email.`
  - When the session ends (`SIGNED_OUT`), sign-in shows. After signing in again the same hash is still open.
  - Two companies show a picker and the choice is remembered; one company shows none.
  - `explain` for Postgres `42703` reads `This server needs an update. Ask your agent to run the Open Construction installer again.` For `no_rate` the hint is `Set a rate on the job first.` For a failed fetch it reads `Can’t reach your server. Check the connection and try again.` Other refusals keep the database's message and hint.
- [ ] **Step 2:** Run `pnpm test:desk`. Expected: FAIL.
- [ ] **Step 3: Build it.**
  - Vite `base: './'`, so the build works under any folder.
  - Supabase client: `detectSessionInUrl: false` (the hash is ours) and `storageKey: 'open-construction.desk.' + host`.
  - Colors, fonts, light and dark: the consent page's variables.
  - Menu: Review, and Agents linking to the existing connections page. No dead links to screens that don't exist yet.
  - Queries refetch on focus.
  - `index.html` carries this policy, relaxed only in dev:
```
default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; base-uri 'none'; form-action 'none'
```
  - `serve.mjs` serves `apps/desk/dist` at `/desk/`.
- [ ] **Step 4:** Run `pnpm test:desk && pnpm typecheck && pnpm test && pnpm desk:build`. Expected: PASS and a build in `apps/desk/dist`.
- [ ] **Step 5: See it.** `pnpm web`, open `http://127.0.0.1:3000/desk/`, sign in with a code from Mailpit (`http://127.0.0.1:54324`). Expected: the empty review page, with no policy errors in the console.
- [ ] **Step 6:** Commit: `Web desk: open, sign in, pick the business`.

### Task 6: The review page

**Files:**
- Create: `apps/desk/src/review/{ReviewPage,NeedsYou,DayWork,ReadyToBill,AgentChanges,PunchEditor,ExpenseEditor}.tsx`
- Modify: `apps/desk/src/shell.tsx`
- Test: `apps/desk/test/review.test.tsx`

**Interfaces:**
- Consumes: everything in Tasks 2 to 5.

- [ ] **Step 1: Write the failing tests**, with the `packages/client` reads and writes mocked and the test process in `TZ=Asia/Tokyo`:
  - The blocks appear in this order: Needs you, Today, Ready to bill, Agent changes today. The header count equals the number of items.
  - An automatic clock-out at `2026-12-21T01:42Z` for a Los Angeles company reads `clocked out by phone 5:42 PM`.
  - `11.5 h, no break` shows for `no_break`; `still running since Dec 19` for `running`; `overlaps another punch`; `no job`; `15 h` for `long`.
  - Right appears only when `canConfirm`. While it saves, the button is disabled, so a double click saves once.
  - Fix opens the editor under the row with focus in the first field. Escape closes it and returns focus to Fix.
  - Saving a punch calls `apply_changes` once and then refreshes every block.
  - A `billing_locked` refusal shows its message, and the typed values stay.
  - A billed or paid punch shows `On an invoice or report` or `Paid`, with no edit button.
  - The previous and next arrows change Today and Agent changes only. Next is disabled on today.
  - Draft invoice calls `createInvoiceDraft` for that job, then the draft appears in the list. A job with hours and no rate reads `Needs a rate` with no button.
  - Agent changes counts requests that aren't undone. Opening it lists each with what changed, from and to. Undo asks for a second press (`Press again to undo`). A `changed_since` refusal shows its message.
  - With nothing anywhere: `Nothing needs you tonight.`
  - One block failing to load shows its error and a Try again button; the others still show.
- [ ] **Step 2:** Run `pnpm test:desk`. Expected: FAIL.
- [ ] **Step 3: Build the page.** Each block is its own query. Every write invalidates all four. One column under 640 px. Real buttons, labels on every field, and errors in `role="alert"`.
- [ ] **Step 4:** Run `pnpm test:desk && pnpm typecheck`. Expected: PASS.
- [ ] **Step 5:** Commit: `Web desk: tonight's review`.

### Task 7: The whole evening, in a real browser, then ship

**Files:**
- Create: `tests/desk/{playwright.config.ts,evening.spec.ts}`
- Modify: `.github/workflows/ci.yml`, `.github/workflows/pages.yml`, `installer/install.mjs`, `apps/web/index.html`, `package.json` (`test:e2e`), `README.md`, `docs/ARCHITECTURE.md`, `docs/INSTALL-FOR-AGENTS.md`

- [ ] **Step 1: Write the test.** `owner()` and `connect()` set up a company whose agent records a day: a normal punch, an 11.5 h punch with no break, an $84 expense and a wrongly named customer. The test signs in with the Mailpit code, then:
  - confirms the odd punch and sees the count drop by one;
  - fixes the normal punch's end and sees the day's hours change;
  - drafts the invoice and sees its total equal the agent's `get_document` total;
  - undoes the customer change and sees the count of agent changes drop;
  - repeats the confirm step with the keyboard only;
  - at 390 px wide, finds no sideways scrolling;
  - fails on any console error.
- [ ] **Step 2:** Run `pnpm desk:build && pnpm test:e2e`. Expected: PASS. Fix what it finds.
- [ ] **Step 3: CI and publishing.** `ci.yml` runs `test:desk`, `desk:build`, installs Chromium and runs `test:e2e`. `pages.yml` sets up pnpm, builds, copies `apps/desk/dist` to `site/desk`, and also triggers on `apps/desk/**` and `packages/**`. `404.html` stays the consent page.
- [ ] **Step 4: Installer.** Print `desk_url` beside `agents_page`: `<consent base>/desk/#/s/<host>/<key>/review` on a shared copy, `<site>/desk/` on a local or own one. Run `pnpm install:local` and check that the printed address opens.
- [ ] **Step 5: Docs.** README status, the desk and `packages/client` in ARCHITECTURE, and `desk_url` in INSTALL-FOR-AGENTS.
- [ ] **Step 6:** Run `pnpm typecheck && pnpm test && pnpm test:db && pnpm test:mcp && pnpm test:desk && pnpm test:e2e`. Expected: all PASS.
- [ ] **Step 7: Land it.** Commit, merge to main, push, delete the branch and this plan. Confirm CI and Pages are green, `https://connect.pocketsecretary.io/desk/` loads, and an `/oauth/consent` address there still opens the consent page. Update the Open Construction handoff.
