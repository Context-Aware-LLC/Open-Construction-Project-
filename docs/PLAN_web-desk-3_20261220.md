# Web desk, part 3: the other screens. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The owner can find and fix every record from the desk (calendar, customers, jobs, time, expenses, activity, agents, settings), pair a phone, and download the books as an export bundle the CLI accepts.

**Architecture:** Same as parts 1 and 2. Reading, pricing and edit-to-ops code goes in `packages/client` (takes any Supabase client; pure parts get unit tests, database parts get tests against the local stack in `tests/mcp/client.test.ts`). Each screen is a thin React page in `apps/desk/src/<screen>/` that calls it and saves through `apply_changes`. The database stays the judge of every write.

**Tech Stack:** TypeScript, React 19, Vite 7, Vitest 3.2, `@tanstack/react-query` 5, Testing Library (jsdom, `TZ=Asia/Tokyo`), Playwright. New in the desk, builder's choice within the constraints below: a zip writer (`fflate`), a pure-JS SHA-256 (`@noble/hashes`), a QR encoder (`qrcode-generator`, already used by the `document` function).

**Spec:** [DESIGN_web-desk_20261220.md](DESIGN_web-desk_20261220.md) ("The other screens", "Safety", "Room to grow", "Done when")

Part 3 is the last desk part. Phase 5 (release validation) follows it.

## Global Constraints

- Work on branch `web-desk-3`. Stage by explicit path. The repo is SHA-256: a new workflow checks out by hand as `ci.yml` does.
- `packages/*` use relative imports with `.ts` extensions and no npm imports, so Deno, Vite and Node load them as is. A browser-only dependency lives in `apps/desk`, never in `packages/*`.
- MCP tool results don't change. Code moved out of `supabase/functions/mcp` is imported back by it.
- Every business write goes through `apply_changes`, one call per save, with ids the desk makes (`newId`). Company details use `companies` update, settings use `put_settings`.
- The page's content policy stays `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; frame-src blob:`. No third-party loads, no inline styles or scripts. Images from storage are downloaded and shown as blob URLs, never as signed `https:` URLs. SVG is built as React elements, never `dangerouslySetInnerHTML`.
- Server text (names, notes, addresses, receipts, agent names) is rendered as text.
- "Today", typed times and appointment dates are in the company's time zone, never the browser's. An appointment's `date` is a local calendar date, never an instant.
- Show the worker's name only when the company has more than one member. No screen filters to "me".
- Buttons follow `useSession().company.level`; the database still refuses what the desk fails to hide. Issuing, voiding, deleting, disconnecting an agent and undo ask for a second press that says what will happen (`billing/ConfirmButton.tsx`).
- A refusal shows the database's own reason and what would unlock the record. What the owner typed stays in the form.
- Run the CLI as `pnpm exec supabase`, never `npx supabase`. After adding a file under `packages/client`, `pnpm exec supabase stop` then `pnpm db:start`, or the MCP function fails with BOOT_ERROR.
- English only. Usable at phone width and by keyboard: every action reachable by Tab, visible focus, no hover-only controls.

## Review Focus

1. **Search text with `,` `(` `)` `%` `_` `*`** in customers and jobs: must not change the query's meaning or error. Use the shared `like()`. (Task 4)
2. **Delete a customer or job that other records point at:** the reason shows and Archive is offered; nothing is half-deleted. (Tasks 4, 5)
3. **A settings save when the phone has written keys the desk doesn't know** (`branding` fields, `company` extras, `employee/<id>`): they survive. (Task 9)
4. **Export while an agent changes the books, more than 1,000 rows in a table, or a receipt missing from storage:** it restarts, pages, or names the missing file; it never hands over a bundle that fails `check`. (Task 11)
5. **A pairing code:** works once, expires, and never enters the address bar, history, `localStorage` or a console message. (Task 10)

## Files

| File | Responsibility |
|---|---|
| `supabase/migrations/20261220000013_owner_summary.sql` | `owner_company_summary(p_company)` |
| `packages/client/src/calendar.ts` | Week of appointments, appointment form to ops |
| `packages/client/src/directory.ts` | Customers and jobs: lists, detail, form to ops, tasks |
| `packages/client/src/ledger.ts` | Punches and expenses by date range |
| `packages/client/src/settings.ts` | Business, rates, tax, terms, payment methods, appearance |
| `packages/client/src/agents.ts` | Connections: list, level, disconnect |
| `packages/client/src/pairing.ts` | Pairing code, minting a token |
| `packages/client/src/exporter.ts` | The export bundle, built in the browser |
| `apps/desk/src/screens.ts` | The menu: one entry per screen |
| `apps/desk/src/ui/*.tsx` | Page title, field, search box, date range, list/detail layout |
| `apps/desk/src/{calendar,customers,jobs,ledger,activity,agents,settings}/*.tsx` | One folder per screen |

---

### Task 1: The menu and the shared page pieces

**Files:**
- Create: `apps/desk/src/screens.ts`, `apps/desk/src/ui/Page.tsx`, `apps/desk/src/ui/Field.tsx`, `apps/desk/src/ui/Search.tsx`, `apps/desk/src/ui/DateRange.tsx`
- Modify: `apps/desk/src/shell.tsx`, `apps/desk/src/styles.css`
- Test: `apps/desk/test/shell.test.tsx`

**Interfaces:**
- Produces:
```ts
export interface Screen { key: string; label: string; show?: Level; component: (p: { id?: string }) => ReactNode; also?: string[] }
export const SCREENS: Screen[];            // order = menu order; `also` = other hash screens that highlight this entry
export function Page(p: { title: string; aside?: ReactNode; children: ReactNode }): JSX.Element;   // the one <h1>
export function Field(p: { label: string; children: ReactNode; hint?: string }): JSX.Element;       // label tied to its control
export function Search(p: { value: string; onChange(v: string): void; label: string }): JSX.Element; // debounced 250 ms
export function DateRange(p: { from: string; to: string; onChange(r: { from: string; to: string }): void }): JSX.Element; // YYYY-MM-DD
```
- Consumes: `parseHash`, `screenHash` (`apps/desk/src/server.ts`), `useSession`.

- [ ] **Step 1: Write the failing tests** in `shell.test.tsx` (mock `session.tsx` as `billing.test.tsx` does):
  - Every `SCREENS` entry renders a menu link whose `href` is `screenHash(key)`; the entry for the current screen has `aria-current="page"`, including when the hash is `#/s/<host>/<key>/invoice/<id>` (via `also`).
  - An unknown screen key renders the review page.
  - `Search` calls `onChange` once, 250 ms after the last keystroke.
  - `Field` makes `getByLabelText(label)` find its input.
  - At a 375 px-wide window the menu is a `<details>` summary reachable by keyboard (assert the summary is focusable and toggling shows the links).
- [ ] **Step 2:** Run `pnpm --filter @open-construction/desk test -- shell`. Expected: FAIL, modules not found.
- [ ] **Step 3: Implement** `SCREENS` with the existing three entries (Review, Invoices and reports with `also: ['invoice','report']`) in the order Review, Calendar, Customers, Jobs, Time, Expenses, Invoices and reports, Activity, Agents, Settings; later tasks add their entries. `Shell` builds the menu from it and `App` picks the component by key. Remove the `agentsPage` link in `shell.tsx` only in Task 8.
- [ ] **Step 4:** Run it again. Expected: PASS, with the part 1 and 2 desk tests.
- [ ] **Step 5: Commit** `git add apps/desk/src/screens.ts apps/desk/src/ui apps/desk/src/shell.tsx apps/desk/src/styles.css apps/desk/test/shell.test.tsx`

### Task 2: Owner-only company summary

**Files:**
- Create: `supabase/migrations/20261220000013_owner_summary.sql`
- Test: `tests/db/owner-summary.test.ts`

**Interfaces:**
- Produces: `public.owner_company_summary(p_company uuid) returns jsonb`, the same value as `company_summary`. Executable by `authenticated` only. Refuses with `not_allowed` (errcode 42501) unless the caller is signed in directly (`private.client_id() is null`) at level `money` for that company, the same rule as `create_pairing_token`.

- [ ] **Step 1: Write the failing tests** with `world()`: the owner's call equals `company_summary` called as service; an agent at `money` is refused with `not_allowed`; an agent at `look` is refused; a member of another company is refused; `anon` has no execute.
- [ ] **Step 2:** Run `pnpm test:db -- owner-summary`. Expected: FAIL, function does not exist.
- [ ] **Step 3: Write the migration** as a security definer wrapper around `company_summary`, with the owner check first.
- [ ] **Step 4:** Run `pnpm exec supabase migration up --local && pnpm test:db`. Expected: PASS, old tests included.
- [ ] **Step 5: Commit** both files.

### Task 3: Calendar

**Files:**
- Create: `packages/client/src/calendar.ts`, `apps/desk/src/calendar/CalendarPage.tsx`, `apps/desk/src/calendar/AppointmentForm.tsx`
- Modify: `packages/client/src/index.ts`, `apps/desk/src/screens.ts`
- Test: `packages/client/test/calendar.test.ts`, `tests/mcp/client.test.ts` (new `describe`), `apps/desk/test/calendar.test.tsx`

**Interfaces:**
- Produces:
```ts
export interface AppointmentView { id: string; date: string; time: string | null; endTime: string | null; half: 'morning' | 'afternoon'; kind: 'work' | 'walkthrough' | 'other'; status: 'booked' | 'cancelled'; customer: { id: string; name: string; phone: string | null; address: string | null }; job: { id: string; name: string } | null; notes: string | null; tasks: string[]; source: 'app' | 'web' | 'agent' | 'import' }
export interface AppointmentEdit { customerId: string; jobId: string; date: string; time: string; endTime: string; half: 'morning' | 'afternoon'; kind: AppointmentView['kind']; notes: string; tasks: string[] }   // '' = none; time as HH:MM
export async function weekOf(ctx: Ctx, anyDay: string, opts?: { cancelled?: boolean }): Promise<{ days: string[]; appointments: AppointmentView[] }>; // Monday to Sunday containing anyDay
export function appointmentForm(a: AppointmentView | null, day: string): AppointmentEdit;
export function appointmentOps(a: AppointmentView | null, edit: AppointmentEdit): Op[];   // insert uses newId and source 'app'
export function cancelOps(a: AppointmentView): Op[];                                       // status 'cancelled', never a delete
export function customerChoices(ctx: Ctx, text: string): Promise<{ id: string; name: string }[]>;  // 20 best matches, uses like()
```
- Consumes: `like`, `apply`, `newId` (Task 4 moves `like` to the client; until then import it from `context.ts` where Task 4 adds it, so do Task 4's step 3 first if building out of order).

- [ ] **Step 1: Write the failing unit tests** for the pure functions (zone `America/Los_Angeles`):
  - `appointmentOps(null, edit)` inserts one row with `source: 'app'`, `status: 'booked'`, the given tasks as `{id, text, done:false}`, and `half` taken from `time` when a time is given (11:59 morning, 12:00 afternoon).
  - Editing only `notes` yields one update setting only `notes`.
  - `endTime` without `time` throws `Refusal('invalid', …)`; `endTime <= time` throws.
  - Editing an appointment keeps task ids and `done` for tasks whose text is unchanged.
  - `cancelOps` sets `status: 'cancelled'`.
  - `weekOf('2026-12-20')` days run `2026-12-14` to `2026-12-20`.
- [ ] **Step 2:** Run `pnpm test -- calendar`. Expected: FAIL.
- [ ] **Step 3: Implement** the pure functions, then `weekOf` and `customerChoices` (read `appointments` with the customer and job embedded, ordered by date, half, time, as `get_agenda` does).
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5: Write the failing stack test** in `tests/mcp/client.test.ts`: a booking made through `appointmentOps` appears in the agent's `get_agenda`; a cancelled one is gone from `weekOf` by default and back with `cancelled: true`; a web-booked appointment (`source: 'web'`) is returned with `source: 'web'`.
- [ ] **Step 6:** Run `pnpm test:mcp -- client`. Expected: PASS after the implementation, FAIL before it.
- [ ] **Step 7: Write the failing screen tests** (mock `@open-construction/client`): the week shows seven columns with today marked; a booked visit shows time or "Morning", customer and job; "Booked online" shows for `source: 'web'`; Add opens the form with the clicked day; saving calls `apply` once; Cancel needs a second press; a refusal shows its reason and keeps the form's values; arrow buttons move a week; at `look` level the Add and Cancel controls are absent.
- [ ] **Step 8: Implement** `CalendarPage` (week grid; below 600 px a single column per day) and `AppointmentForm` (customer search with `Search`, job select limited to that customer's active jobs, date, optional times, kind, notes, tasks one per line). Add the entry to `SCREENS`.
- [ ] **Step 9:** Run `pnpm --filter @open-construction/desk test -- calendar`. Expected: PASS.
- [ ] **Step 10: Commit** by path.

### Task 4: Customers

**Files:**
- Create: `packages/client/src/directory.ts` (customer half), `apps/desk/src/customers/CustomersPage.tsx`, `apps/desk/src/customers/CustomerPage.tsx`, `apps/desk/src/customers/CustomerForm.tsx`
- Modify: `packages/client/src/context.ts` (adds `like`), `supabase/functions/mcp/context.ts` (re-export `like` from the client), `packages/client/src/index.ts`, `apps/desk/src/screens.ts`
- Test: `packages/client/test/directory.test.ts`, `tests/mcp/client.test.ts`, `apps/desk/test/customers.test.tsx`

**Interfaces:**
- Produces:
```ts
export function like(text: string): string;   // unchanged behaviour, moved
export interface CustomerRow { id: string; name: string; phone: string | null; email: string | null; address: string | null; owed: number; unbilled: number }
export interface CustomerView extends CustomerRow { notes: string | null; hourlyRate: number | null; language: 'en' | 'es' | null; jobs: { id: string; name: string; status: 'active' | 'archived'; rate: number | null }[]; upcoming: AppointmentView[]; unpaid: { id: string; number: number | null; total: number; dueDate: string | null }[] }
export interface CustomerEdit { name: string; phone: string; email: string; address: string; notes: string; hourlyRate: string; language: '' | 'en' | 'es' }   // rate as typed in the company's number format
export function customerList(ctx: Ctx, opts: { text?: string; page?: number }): Promise<{ rows: CustomerRow[]; more: boolean }>;   // 50 a page, name order
export function customerView(ctx: Ctx, id: string): Promise<CustomerView>;
export function customerForm(c: CustomerView | null): CustomerEdit;
export function customerOps(c: CustomerView | null, edit: CustomerEdit, company: Company): Op[];
export function removeOps(table: 'customers' | 'jobs', id: string): Op[];
```
- `owed` is the sum of that customer's issued, unpaid invoices (`status = 'sent'`), `unbilled` the total from `unbilledByJob` for their jobs. Both must equal what `get_customer` returns as `owed` and `unbilled`.

- [ ] **Step 1: Write the failing unit tests:** `customerOps(null, …)` with an empty name throws `Refusal('invalid')`; editing only the phone yields one update setting only `phone`; a blank optional field becomes `null`; `hourlyRate` `'45,50'` in a `de` currency format and `'45.50'` in `USD` both become 45.5, `'-3'` and `'abc'` throw; `like('a,b)(%_*')` contains none of `, ( ) % _ *` besides its outer `%`.
- [ ] **Step 2:** Run `pnpm test -- directory`. Expected: FAIL.
- [ ] **Step 3: Implement** the above. Move `like` into `context.ts` and make the MCP context re-export it. Batch the `owed` and `unbilled` reads for a page of customers in two queries, not one per row.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5: Write the failing stack tests:** `customerView` `owed` and `unbilled` equal `get_customer` for the same customer; a customer named `Smith, (Jr) 100%` is found by searching `Smith, (Jr)` and by `100%` without error; `removeOps` on a customer with a job fails with `Refusal` code `in_use`; on a new customer it deletes it.
- [ ] **Step 6: Write the failing screen tests:** the list searches and pages ("Show more"); a customer's page lists jobs, upcoming visits, what they owe and links to each; the form saves only changed fields; Delete is a second press, and on `in_use` the page says why and offers Archive jobs instead of retrying; a name like `<img src=x onerror=alert(1)>` renders as text.
- [ ] **Step 7: Implement** the three components and the `SCREENS` entry (`also: ['customer']`; ids ride in the hash as `customer/<id>`).
- [ ] **Step 8:** Run `pnpm test -- directory && pnpm test:mcp -- client && pnpm --filter @open-construction/desk test -- customers`. Expected: PASS.
- [ ] **Step 9: Commit** by path.

### Task 5: Jobs

**Files:**
- Create: `apps/desk/src/jobs/JobsPage.tsx`, `apps/desk/src/jobs/JobPage.tsx`, `apps/desk/src/jobs/JobForm.tsx`, `apps/desk/src/jobs/Tasks.tsx`, `apps/desk/src/jobs/Photos.tsx`
- Modify: `packages/client/src/directory.ts` (job half), `supabase/functions/mcp/tools/customers.ts` (`get_job` imports the hours-per-task code), `packages/client/src/index.ts`, `apps/desk/src/screens.ts`
- Test: `packages/client/test/directory.test.ts`, `tests/mcp/client.test.ts`, `apps/desk/test/jobs.test.tsx`

**Interfaces:**
- Produces:
```ts
export interface JobRow { id: string; name: string; address: string; status: 'active' | 'archived'; customer: { id: string; name: string } | null; rate: number | null; unbilled: number; system: boolean }
export interface TaskView { id: string; text: string; done: boolean; categoryId: string | null; hours: number }
export interface JobView extends JobRow { autoClockIn: boolean; autoClockOut: boolean; documentLanguage: 'en' | 'es' | null; tasks: TaskView[]; totalHours: number; punches: PunchView[]; expenses: ExpenseView[]; documents: DocListItem[]; photos: { id: string; path: string; at: string }[] }
export interface JobEdit { name: string; customerId: string; address: string; hourlyRate: string; autoClockIn: boolean; autoClockOut: boolean; documentLanguage: '' | 'en' | 'es' }
export function jobList(ctx: Ctx, opts: { text?: string; status?: 'active' | 'archived'; page?: number }): Promise<{ rows: JobRow[]; more: boolean }>;
export function jobView(ctx: Ctx, id: string): Promise<JobView>;
export function jobForm(j: JobView | null): JobEdit;
export function jobOps(j: JobView | null, edit: JobEdit, company: Company): Op[];
export function archiveOps(j: JobView, archived: boolean): Op[];           // status + archived_at together
export function taskOps(j: JobView, tasks: { id?: string; text: string; done: boolean; categoryId: string | null }[]): Op[];   // inserts, updates, deletes, positions 0..n
export function hoursPerTask(ctx: Ctx, punches: Row[], marks: Row[], tasks: Row[]): Map<string, number>;   // moved out of get_job
export function photoBlob(ctx: Ctx, path: string): Promise<Blob>;
```
- Consumes: `PunchView`, `ExpenseView` (`review.ts`), `DocListItem` (`documents.ts`), `removeOps`, `customerChoices` (Task 4, 3).

- [ ] **Step 1: Write the failing unit tests:** `jobOps(null, …)` needs a name; a rate `'0'` is allowed (free work), a negative is refused; `taskOps` keeps the ids of unchanged tasks, deletes removed ones and renumbers positions without gaps; `archiveOps(j, true)` sets `status: 'archived'` and `archived_at`, and `false` clears both; the "no job" bucket (`system: true`) refuses `jobOps` edits to its name and `removeOps`.
- [ ] **Step 2:** Run `pnpm test -- directory`. Expected: FAIL.
- [ ] **Step 3: Implement.** `hoursPerTask` is the body of `get_job`'s per-task loop, moved as is; `get_job` calls it. `photoBlob` downloads from `company-files` through the caller's client.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5: Write the failing stack tests:** `hoursPerTask` through `jobView` equals `get_job`'s `tasks[].hours` and `total_hours`; a job with a punch on an issued invoice refuses `removeOps` with `in_use` or `billing_locked` and archiving it works; `photoBlob` returns the bytes uploaded for a `job_photo` attachment.
- [ ] **Step 6: Write the failing screen tests:** list filters Active/Archived and searches; the job page shows tasks with hours, time, expenses, documents and photos (photo `<img>` `src` starts with `blob:`); a task can be added, ticked, renamed and removed in one save; archiving and un-archiving; Delete a job with records shows the reason and offers Archive; the punches and expenses on the page open the review's editors in place.
- [ ] **Step 7: Implement** the components (reuse `review/PunchEditor.tsx`, `review/ExpenseEditor.tsx`, `review/useEditing.ts`), and the `SCREENS` entry (`also: ['job']`).
- [ ] **Step 8:** Run `pnpm test -- directory && pnpm test:mcp -- client && pnpm --filter @open-construction/desk test -- jobs`. Expected: PASS.
- [ ] **Step 9: Commit** by path.

### Task 6: Time and Expenses

**Files:**
- Create: `packages/client/src/ledger.ts`, `apps/desk/src/ledger/TimePage.tsx`, `apps/desk/src/ledger/ExpensesPage.tsx`, `apps/desk/src/ledger/Receipt.tsx`
- Modify: `packages/client/src/index.ts`, `apps/desk/src/screens.ts`
- Test: `tests/mcp/client.test.ts`, `apps/desk/test/ledger.test.tsx`

**Interfaces:**
- Produces:
```ts
export interface RangeFilter { from: string; to: string; jobId?: string; billing?: 'unbilled' | 'billed' | 'paid' }   // from/to inclusive company days
export function punchesIn(ctx: Ctx, f: RangeFilter): Promise<{ punches: PunchView[]; hours: number }>;   // oldest first, odd-punch flags set, every row (paged past 1,000)
export function expensesIn(ctx: Ctx, f: RangeFilter): Promise<{ expenses: ExpenseView[]; total: number }>;
export function receiptBlob(ctx: Ctx, path: string): Promise<Blob>;
```
- Consumes: `all`, `PunchView`, `ExpenseView`, `flaggable`, `punchFlags` as the review page does.

- [ ] **Step 1: Write the failing stack tests:** a range whose first day starts at the company's midnight (not UTC's) includes a punch at 23:30 local and excludes one at 00:30 the next local day; `hours` equals the sum of `get_time`'s hours for the same range; 1,200 punches in range are all returned; `billing: 'unbilled'` excludes a punch on an invoice; `expensesIn` `total` equals `get_expenses`'s.
- [ ] **Step 2:** Run `pnpm test:mcp -- client`. Expected: FAIL.
- [ ] **Step 3: Implement** both reads, using `dayStart` for the range edges, and `receiptBlob` like `photoBlob`.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5: Write the failing screen tests:** each page defaults to the last 7 days ending today (company day); changing `DateRange` or the job refetches; a punch row opens `PunchEditor` in place and its odd-punch flags show; a billed punch shows the lock reason instead of an editor; the expense editor shows the receipt image (`blob:` src) beside the fields, and a missing receipt shows "Receipt not found" without breaking the page; the worker's name shows only with `members > 1`.
- [ ] **Step 6: Implement** `TimePage` and `ExpensesPage`; add both entries to `SCREENS`.
- [ ] **Step 7:** Run `pnpm test:mcp -- client && pnpm --filter @open-construction/desk test -- ledger`. Expected: PASS.
- [ ] **Step 8: Commit** by path.

### Task 7: Activity

**Files:**
- Create: `apps/desk/src/activity/ActivityPage.tsx`, `apps/desk/src/review/Request.tsx` (extracted from `AgentChanges.tsx`)
- Modify: `packages/client/src/history.ts`, `apps/desk/src/review/AgentChanges.tsx`, `apps/desk/src/screens.ts`
- Test: `tests/mcp/client.test.ts`, `apps/desk/test/activity.test.tsx`

**Interfaces:**
- Produces: `changeRequests` gains `by?: string` in its options, an agent connection id or `'app'`; `ChangeRequest` gains `byId: string | null`. `agentsOnly` stays.
```ts
export function changeSources(ctx: Ctx): Promise<{ id: string; name: string }[]>;   // every agent connection, revoked ones too, plus { id: 'app', name: 'The app' }
```

- [ ] **Step 1: Write the failing stack tests:** with two agents each making a change, `by` one id returns only its requests; `by: 'app'` returns the owner's own; requests of a disconnected agent are still found by its id.
- [ ] **Step 2:** Run `pnpm test:mcp -- client`. Expected: FAIL.
- [ ] **Step 3: Implement** the filter and `changeSources`. Extract `Request` from `AgentChanges.tsx` unchanged so the review page and Activity share it.
- [ ] **Step 4:** Run it. Expected: PASS, review tests too.
- [ ] **Step 5: Write the failing screen tests:** the page defaults to the last 7 days, everyone; picking an agent filters; each request shows who, when, a before-and-after line per field (as `changeText.ts`), and Undo needing a second press; an undone request says so and has no Undo; a refused undo shows the database's reason.
- [ ] **Step 6: Implement** `ActivityPage`; add the entry to `SCREENS`.
- [ ] **Step 7:** Run `pnpm --filter @open-construction/desk test`. Expected: PASS (all desk tests).
- [ ] **Step 8: Commit** by path.

### Task 8: Agents

**Files:**
- Create: `packages/client/src/agents.ts`, `apps/desk/src/agents/AgentsPage.tsx`
- Modify: `apps/desk/src/shell.tsx` (drop the `agentsPage` link), `apps/desk/src/server.ts` (drop `agentsPage`), `apps/desk/src/screens.ts`, `apps/web/oauth/consent/index.html` (the `/connections` path redirects; its list code goes), `docs/AGENT-CONNECT.md`
- Test: `tests/mcp/client.test.ts`, `apps/desk/test/agents.test.tsx`, `tests/desk/evening.spec.ts` (replace any step that used the connections page)

**Interfaces:**
- Produces:
```ts
export interface AgentView { id: string; clientId: string; name: string; level: Level; connectedAt: string; lastSeenAt: string | null }
export function agentList(ctx: Ctx): Promise<AgentView[]>;              // not revoked, newest first
export function setAgentLevel(ctx: Ctx, id: string, level: Level): Promise<void>;
export function disconnectAgent(ctx: Ctx, a: AgentView): Promise<void>;  // revoke_agent, then end its OAuth grant unless it still works for another business
export const LEVEL_TEXT: Record<Level, string>;                          // the consent page's wording, one copy
```

- [ ] **Step 1: Write the failing stack tests:** `agentList` shows a connected agent with its level; `setAgentLevel` to `look` makes that agent's next write fail with `permission_level`; `disconnectAgent` makes its next call fail and removes it from the list; an agent connected to two of the owner's businesses keeps its grant after one is disconnected.
- [ ] **Step 2:** Run `pnpm test:mcp -- client`. Expected: FAIL.
- [ ] **Step 3: Implement** `agents.ts`. The grant is ended with `DELETE <url>/auth/v1/user/oauth/grants?client_id=…` and the session's token, as the consent page does today; a failure there is ignored after the revoke succeeded.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5: Write the failing screen tests:** each agent shows name, level select, "connected" and "last used" dates; changing a level saves at once and shows a refusal on failure, restoring the old value; Disconnect needs a second press; with none connected the page says how to connect one, linking to `docs/AGENT-CONNECT.md`'s address as the installer prints it; the page is absent from the menu for a session below `money`.
- [ ] **Step 6: Implement** `AgentsPage`. In the consent page keep only consent; a `/connections` visit does `location.replace` to `<desk>/#/s/<host>/<key>/agents` (same server and key it already parses from its own address).
- [ ] **Step 7:** Run `pnpm test:mcp -- client && pnpm --filter @open-construction/desk test -- agents && pnpm test:e2e`. Expected: PASS; the e2e visit to `/connections` ends on the desk's Agents page.
- [ ] **Step 8: Commit** by path.

### Task 9: Settings

**Files:**
- Create: `packages/client/src/settings.ts`, `apps/desk/src/settings/SettingsPage.tsx`, `apps/desk/src/settings/Business.tsx`, `apps/desk/src/settings/Appearance.tsx`
- Modify: `packages/client/src/print.ts` (export the `branding` and extras readers' value types, nothing else), `packages/client/src/index.ts`, `apps/desk/src/screens.ts`
- Test: `packages/client/test/settings.test.ts`, `tests/mcp/client.test.ts`, `apps/desk/test/settings.test.tsx`

**Interfaces:**
- Produces:
```ts
export interface BusinessEdit { name: string; phone: string; email: string; address: string; licenseNumber: string; defaultRate: string; taxLabel: string; taxRate: string; termsDays: string; invoiceNotes: string; paymentMethods: string[] }
export interface Appearance { logoDataUri: string | null; logoPlacement: 'left' | 'center' | 'right'; accentColor: string; fontFamily: 'sans' | 'serif' | 'mono'; documentTitle: string; showStatusBadge: boolean }
export function loadSettings(ctx: Ctx): Promise<{ business: Row; values: Record<string, unknown> }>;   // companies row + every company_settings value by key
export function businessForm(company: Row): BusinessEdit;
export function businessPatch(company: Row, edit: BusinessEdit, c: Company): Row;       // only changed columns; blank optional = null; throws Refusal('invalid')
export function appearanceForm(values: Record<string, unknown>): Appearance;
export function appearanceValue(values: Record<string, unknown>, edit: Appearance): Record<string, unknown>;   // the stored `branding` object with the edited keys replaced and every other key kept
export function saveBusiness(ctx: Ctx, patch: Row): Promise<void>;                     // update companies; nothing when the patch is empty
export function saveAppearance(ctx: Ctx, value: Record<string, unknown>): Promise<void>; // put_settings({ branding: value })
export function logoFromFile(file: Blob): Promise<string>;                              // PNG or JPEG data URI of at most 400,000 characters, scaled down on a canvas; refuses other types
```
- Currency and time zone show as read-only text with "Set when the server was installed; changing them would reprice past records." (Claude's call, see end.)

- [ ] **Step 1: Write the failing unit tests:** `businessPatch` of an unchanged form is `{}`; `taxRate` `'8.25'` becomes 8.25, `'101'` and `'-1'` throw; `termsDays` `'30'` becomes 30, `'1.5'` and `'400'` throw; more than 10 payment methods throw; blank `taxLabel` becomes `null`; `appearanceValue({ branding: { logoDataUri, extra: 1 } }, edit)` keeps `extra: 1`; an accent that isn't `#rrggbb` throws; a `documentTitle` longer than 24 characters throws.
- [ ] **Step 2:** Run `pnpm test -- settings`. Expected: FAIL.
- [ ] **Step 3: Implement** the above. The limits are the table's checks in `20261209000001_core_tables.sql`; take them from there, not from memory.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5: Write the failing stack tests:** after `saveBusiness`, `get_business` shows the new tax and payment terms; after `saveAppearance`, a draft's `documentPdf` is produced with the new accent (read it back through `loadLook`'s `accent`); a `branding` value holding an unknown key written by the phone still has it afterwards; `employee/<id>` and `company` settings are untouched by either save; an agent at `paperwork` calling `put_settings` is refused (the desk need not hide that).
- [ ] **Step 6: Write the failing screen tests:** sections Business, Rates and tax, Payment, Invoice appearance each save on their own button and show saved or the refusal; Save is disabled while nothing changed; the appearance section says issued invoices keep the look they were first printed with; choosing a logo calls `logoFromFile` and shows a preview as a `data:` image; a 3 MB PNG is scaled until it fits, and a non-image says so.
- [ ] **Step 7: Implement** the page. Sections for phone pairing and export are added by Tasks 10 and 11.
- [ ] **Step 8:** Run `pnpm test -- settings && pnpm test:mcp -- client && pnpm --filter @open-construction/desk test -- settings`. Expected: PASS.
- [ ] **Step 9: Commit** by path.

### Task 10: Connect a phone

**Files:**
- Create: `packages/client/src/pairing.ts`, `apps/desk/src/settings/Phone.tsx`, `apps/desk/src/ui/Qr.tsx`
- Modify: `apps/desk/package.json` (QR encoder), `pnpm-lock.yaml`, `apps/desk/src/settings/SettingsPage.tsx`, `docs/PHONE-CONNECT.md`
- Test: `packages/client/test/pairing.test.ts`, `tests/mcp/client.test.ts`, `apps/desk/test/phone.test.tsx`

**Interfaces:**
- Produces:
```ts
export const PAIR_PREFIX = 'ocpair1.';
export function pairingCode(p: { url: string; key: string; token: string }): string;   // PAIR_PREFIX + base64url(JSON {url, key, token}), UTF-8, no padding
export function parsePairingCode(code: string): { url: string; key: string; token: string };
export function pairingLink(code: string): string;                                      // pocket-secretary://companion?code=<code>
export function createPairing(ctx: Ctx, minutes?: number): Promise<{ token: string; expiresAt: Date }>;   // create_pairing_token, default 60
export function Qr(p: { text: string; size: number; label: string }): JSX.Element;   // desk: an <svg role="img" aria-label> of rects
```

- [ ] **Step 1: Write the failing unit tests:** `pairingCode` equals `installer/pairing.mjs`'s output for the same input (import both); `parsePairingCode(pairingCode(x))` returns `x`; a code with another prefix, or missing fields, throws; a url with non-ASCII characters round-trips; `pairingLink` has the code percent-encoded.
- [ ] **Step 2:** Run `pnpm test -- pairing`. Expected: FAIL.
- [ ] **Step 3: Implement** `pairing.ts` with `btoa`-free base64url (so it runs in Deno, Node and a browser) and `createPairing`.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5: Write the failing stack test:** `createPairing` returns a token the `pair` function redeems into an owner session; redeeming it a second time gets `pairing_invalid`; an agent's `createPairing` is refused.
- [ ] **Step 6: Write the failing screen tests:** "Connect a phone" mints nothing until pressed; pressing shows the QR (`role="img"` with a label), the code text with a Copy button, the link, and "Works once, for the next hour"; the token never appears in `location`, `localStorage`, `sessionStorage` or any `console` call (spy on all of them); leaving the page and coming back shows no code; a refusal shows its reason.
- [ ] **Step 7: Implement** `Phone.tsx` (the code lives in component state only) and `Qr.tsx` (error correction level M, 4-module quiet zone, rects built as React elements). Update `PHONE-CONNECT.md` ("later, from the web desk" is now true).
- [ ] **Step 8:** Run `pnpm test -- pairing && pnpm test:mcp -- client && pnpm --filter @open-construction/desk test -- phone`. Expected: PASS.
- [ ] **Step 9: Commit** by path.

### Task 11: The export bundle, built in the browser

**Files:**
- Create: `packages/client/src/exporter.ts`, `packages/client/src/sha256.ts`
- Modify: `packages/export/src/format.ts` only if a constant the exporter needs isn't exported; `packages/client/src/index.ts`
- Test: `packages/client/test/exporter.test.ts`, `tests/mcp/export.test.ts`

**Interfaces:**
- Consumes: `BUNDLE_*`, `COMPANY_SETTINGS`, `HISTORY_TABLES`, `Manifest`, `FileEntry` from `packages/export/src/format.ts` (pure; `packages/client` may import `packages/export/src/format.ts` and nothing else from that package, because the rest uses `node:`).
- Produces:
```ts
export function sha256Hex(data: Uint8Array | string): string;   // pure JS (crypto.subtle is missing on a plain-http owner's copy)
export interface ExportFile { path: string; bytes: Uint8Array }
export interface ExportSink { add(path: string, bytes: Uint8Array): void | Promise<void> }   // the desk's zip writer; tests use a Map
export interface ExportProgress { stage: 'reading' | 'files' | 'finishing' | 'restarting'; done: number; total: number }
export function exportBooks(ctx: Ctx, sink: ExportSink, onProgress?: (p: ExportProgress) => void, signal?: AbortSignal): Promise<Manifest>;
export class ExportFailed extends Refusal {}   // code 'export_failed'; message names the file or table
```
- `exportBooks` writes `data/<table>.jsonl` for every `BUNDLE_TABLES` and `HISTORY_TABLES` table, `files/<path>` for every file the rows mention, and `manifest.json` last. Rows are read with `all()` ordered by `id`, as the CLI does. The summary comes from `owner_company_summary`, read before and after the tables; if the two differ it starts over (at most 3 times, then `ExportFailed` "The books keep changing; try again in a minute").

- [ ] **Step 1: Write the failing unit tests:** `sha256Hex('abc')` is `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad`, `sha256Hex('')` is `e3b0c442…b855`, and a 1 MB input matches `node:crypto`'s; `exportBooks` against a fake `Db`: the manifest's table counts and hashes match the rows it wrote; a receipt path missing from storage throws `ExportFailed` naming the path and writes no `manifest.json`; a summary that changes between the two reads restarts once and then succeeds; a third change throws; an aborted signal throws and writes no `manifest.json`.
- [ ] **Step 2:** Run `pnpm test -- exporter sha256`. Expected: FAIL.
- [ ] **Step 3: Implement.** Reuse the CLI's logic in shape, not in code: it can't be imported (`node:crypto`, `node:fs`). Keep the two in step with the stack test below.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5: Write the failing stack tests** in `tests/mcp/export.test.ts`, with a company holding 1,200 punches, a receipt, a job photo and a logo attachment:
  - Write the sink's contents to a temp directory, `readBundle` it with `packages/export` and `validateBundle` returns no problems.
  - Its `manifest.tables` counts and hashes equal those of `exportCompany` (service key) for the same company, and `summary` is equal.
  - `restoreBundle` of it into a second, empty company with `dryRun: true` reports ok.
  - An agent's `exportBooks` is refused (`not_allowed`), because of `owner_company_summary`.
- [ ] **Step 6:** Run `pnpm test:mcp -- export`. Expected: PASS after the implementation, FAIL before.
- [ ] **Step 7: Commit** by path.

### Task 12: Export screen

**Files:**
- Create: `apps/desk/src/settings/Export.tsx`, `apps/desk/src/settings/zip.ts`
- Modify: `apps/desk/package.json` (zip writer, pure-JS hash if the builder wants one for `sha256.ts`), `pnpm-lock.yaml`, `apps/desk/src/settings/SettingsPage.tsx`, `docs/EXPORT-FORMAT.md`
- Test: `apps/desk/test/export.test.tsx`

**Interfaces:**
- Produces: `zipSink(): { sink: ExportSink; finish(): Promise<Blob> }` in `zip.ts`. Entries are stored without compression where the content is already compressed (`.jpg`, `.png`, `.pdf`), deflated otherwise. The archive's top folder is `<business name>-export-<YYYY-MM-DD>/`, with the company's day, and the name reduced to `[A-Za-z0-9 _-]`.

- [ ] **Step 1: Write the failing tests:** pressing Export shows progress by stage and a Download link when done (`URL.createObjectURL` mocked); a second press while running does nothing; Cancel aborts and shows no link; an `ExportFailed` shows its message and a Try again button; the zip of a fake book unzips (with the same library) to the exact `data/…`, `files/…` and `manifest.json` entries; the folder name is safe for the business `a/b:c*"d` ; the page says the bundle contains the business's records and files and is not encrypted, and that issued PDFs aren't included and are drawn again after a restore.
- [ ] **Step 2:** Run `pnpm --filter @open-construction/desk test -- export`. Expected: FAIL.
- [ ] **Step 3: Implement** `zip.ts` and `Export.tsx`. Memory: don't hold the bundle twice; hand each file to the zip writer as it is read.
- [ ] **Step 4:** Run it. Expected: PASS.
- [ ] **Step 5:** In `docs/EXPORT-FORMAT.md`, add that a zip of a bundle's folder from the web desk is the same bundle; the CLI's `check` and `restore` take it after unzipping.
- [ ] **Step 6: Commit** by path.

### Task 13: End to end, and closing the part

**Files:**
- Modify: `tests/desk/evening.spec.ts`, `docs/DESIGN_web-desk_20261220.md` (build order: part 3 built), `docs/ARCHITECTURE.md`, `README.md` (status), `docs/IMPLEMENTATION_plan.md` if it lists the desk
- Delete: this plan, in the commit that records the build (the repo's habit: plan files go when their work lands)
- Test: `tests/desk/evening.spec.ts`, `tests/desk/other-screens.spec.ts`

- [ ] **Step 1: Write the failing e2e test** in `other-screens.spec.ts`, against the local stack and Mailpit as `evening.spec.ts` does: an agent records a day and books a visit over MCP; the owner opens each of Calendar, Customers, Jobs, Time, Expenses, Activity, Agents and Settings from the menu with no console error; edits a customer and a job; downloads the export (Playwright `download`), unzips it to a temp folder, and `node packages/export/src/cli.ts check --bundle <dir>` exits 0; connects a phone, reads the code from the page, and `POST /functions/v1/pair` with it returns a session; disconnects the agent and the agent's next MCP call fails.
- [ ] **Step 2: Write the failing phone-width and keyboard test:** at 375 × 800 the menu opens from its button and every screen has no horizontal scroll; Tab from the top of Customers reaches search, the first row, and Add in order, each with a visible focus ring (assert `:focus-visible` outline width above 0).
- [ ] **Step 3:** Run `pnpm test:e2e`. Expected: FAIL until the tasks above are merged on the branch; then fix what it finds.
- [ ] **Step 4:** Run the whole suite: `pnpm typecheck && pnpm test && pnpm test:db && pnpm test:mcp && pnpm test:desk && pnpm test:e2e`. Expected: all PASS, existing counts only grown. Run `pnpm desk:build` and confirm no new inline script or style warnings from the CSP check in the e2e (console clean).
- [ ] **Step 5:** Update the docs named above, mark build order step 3 built in the design doc, and list what's still open (hosted checks below) in the handoff, not the repo.
- [ ] **Step 6: Commit** by path, then merge to `main`, delete the branch and this plan.

---

## Self-review

- **Spec coverage:** Calendar (3), Customers (4), Jobs (5), Time and Expenses (6), Invoices & reports (part 2), Activity (7), Agents and the `/connections` redirect (8), Settings with business details, rates, tax, terms, payment methods, appearance (9), connect a phone (10), export with the owner-only summary and restart-if-the-books-change (2, 11, 12). "Done when": export passes the CLI check (11, 13); phone width and keyboard (1, 13); unit, database and MCP tests still pass (13). Money totals equal the agent's: customers' `owed`/`unbilled` (4), range totals (6). No schema change besides Task 2's function.
- **Not in the design, left out:** adding a punch or expense by hand (the design says "find and fix"); restoring from the browser (non-goal); account deletion (still a phase 5 item).
- **Names:** `like` (4) is used by 3; `removeOps` (4) by 5; `PunchView`/`ExpenseView` exist; `Request` (7) is the extracted `AgentChanges` component; `ExportSink` (11) is built by `zipSink` (12).

## Claude's calls (for Sam to reverse)

- Currency and time zone are read-only on Settings (changing them after records exist would silently reprice or reshuffle days). Say so and it becomes an editable field.
- Disconnecting an agent also ends its OAuth grant, as the consent page's list did.
- The consent page keeps only consent; its `/connections` address redirects into the desk.
- Export is a zip of the CLI's bundle folder, so one format serves both.
- A hand-made pairing code lasts one hour; the installer's still lasts 24.

## Not measured by this plan

A hosted free project's cold start for `document` (part 2's open item), the installer's Docker target, and the PDF preview in a real Chrome. Phase 5 covers them.
