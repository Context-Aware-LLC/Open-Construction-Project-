# Phase 3a: companion server support — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give a phone companion app what it needs from the server: pairing by one-time code, a gap-free change feed for its offline replica, app-only settings, and an owner-run import of a migrated dataset.

**Architecture:** One new migration adds `company_settings`, `create_pairing_token`, `redeem_pairing_token`, `sync_changes` and `import_own_bundle`. A new Edge Function `pair` swaps a pairing token for an owner session. The installer mints a token at the end and prints a pairing code and QR. Writes from the phone use the existing `apply_changes`.

**Tech Stack:** Postgres 17 (Supabase), Deno Edge Functions, supabase-js 2, vitest, Node 22 installer.

**Spec:** `docs/IMPLEMENTATION_plan.md` §3 (Android companion mode), `docs/DESIGN_agent-native-selfhosted_20261209.md` ("one owner identity", "phone connects by scanning a QR code", "migration imports as-is through a privileged import role").

## Global Constraints

- Migrations are append-only: new file `supabase/migrations/20261210000008_companion.sql`; never edit a shipped one.
- Never-break rules are enforced in the database and proven by a `tests/db` test.
- Devices, pairing tokens and imports are never visible to or callable by agents (`private.client_id()` must be null).
- Pairing tokens are stored only as `sha256` hex; the raw token exists only in the response that minted it.
- No customer data passes through any service we run.
- `pnpm typecheck && pnpm test && pnpm test:db && pnpm test:mcp` all pass before each commit.

## Decisions (builder's calls, recorded in the design doc at the end)

- **Change feed by transaction id, not event id.** `audit_events.txid` is already recorded. The cursor is `pg_snapshot_xmin(pg_current_snapshot())` at read time: every transaction below it has finished, so the events in `[since, cursor)` are final and none can appear later. Identity ids are assigned at insert, not commit, so an id cursor can skip a late commit.
- **The feed returns current rows, not event images.** The events only name what changed; the rows come from the tables in the same snapshot, and an id that no longer exists is reported gone. Replaying images in txid order can end on a stale row when two transactions touched one row.
- **App-only settings are key/value rows** (`company_settings`), not columns: schedule, branding, invoice layout and the like differ per client, and separate keys keep two devices from overwriting each other's settings.
- **Pairing mints a normal owner session** through Auth's admin magic-link + verify, so the phone holds an ordinary refresh token and every rule applies to it as to the web desk. No email is sent.
- **Pairing code format:** `ocpair1.` + base64url(JSON `{"url","key","token"}`), where `key` is the publishable key. The same string goes in the QR.
- **Token lifetime:** 60 minutes when the owner mints one, 24 hours from the installer (the phone may be paired later that day). Single use.

## Review Focus

1. A pairing code scanned twice (double tap, retry after a timeout) — the second redeem must fail cleanly with `pairing_invalid`, not mint a second session. Test in Task 2.
2. A phone offline for days, then syncing — `sync_changes` with an old cursor must return every change since, including deletes. Test in Task 1 (`returns deletes as gone`).
3. A write committed by a transaction that was still open when the phone synced — must arrive on the next sync. Test in Task 1 (`never skips a transaction that commits late`).
4. An agent at `money` calling `create_pairing_token` or `import_own_bundle` — refused. Test in Task 1.
5. A migration into a company that already has data — refused with `not_empty`, nothing written. Test in Task 1.

---

### Task 1: Companion migration

**Files:**
- Create: `supabase/migrations/20261210000008_companion.sql`
- Modify: `packages/export/src/format.ts` (add `company_settings` to the table list after `work_categories`)
- Modify: `docs/EXPORT-FORMAT.md` (table list)
- Test: `tests/db/companion.test.ts`

**Interfaces:**
- Produces (SQL, all `set search_path = ''`):
  - table `public.company_settings (id uuid pk, company_id uuid, key text check (key ~ '^[a-z][a-z0-9_./-]{0,99}$'), value jsonb not null, created_at, updated_at, unique (company_id, key), unique (company_id, id))`. RLS: read at `look`, insert/update/delete at `money`. `touch` and `audit` triggers. Added to `private.bundle_tables()` right after `work_categories`.
  - `public.put_settings(p_company uuid, p_values jsonb) returns jsonb` — security invoker; upserts each key of the object; a JSON `null` value deletes the key; returns `{"rows": [...], "deleted": [keys]}`.
  - `public.create_pairing_token(p_company uuid, p_ttl_minutes int default 60) returns text` — security definer; service role, or a first-party (`client_id` null) caller at `money`; `p_ttl_minutes` 1–1440; returns 64 hex chars; deletes the company's expired tokens.
  - `public.redeem_pairing_token(p_token text) returns table (company_id uuid, user_id uuid)` — security definer; execute granted to `service_role` only; marks used atomically; `user_id` is the company's owner; raises `pairing_invalid` when unknown, used or expired.
  - `public.sync_changes(p_company uuid, p_since bigint default null) returns jsonb` — security invoker; shape `{"cursor": bigint, "full": bool, "company": row, "memberships": [rows], "rows": {table: [rows]}, "gone": {table: [ids]}}`. Tables: `private.bundle_tables()`. `p_since` null → every row.
  - `public.import_own_bundle(p_company uuid, p_company_settings jsonb, p_data jsonb, p_expected jsonb, p_dry_run boolean default false) returns jsonb` — security definer; first-party owner of `p_company` only; delegates to `public.import_bundle(p_company, auth.uid(), …)`.

- [ ] **Step 1: Write the failing tests** in `tests/db/companion.test.ts` using `world()`, `as`, `one`, `failure` from `./helpers.ts`:
  - `put_settings stores, replaces and deletes keys` — put `{"schedule": {"morningStart":"08:00"}}`, then `{"schedule": {...new}, "branding": {...}}`, then `{"branding": null}`; final `select key from company_settings` = `['schedule']` with the new value.
  - `settings need money: an agent at paperwork is refused` — `failure(...)` matches `/row-level security|permission_level/`.
  - `pairing token: owner mints, service redeems once` — token matches `/^[0-9a-f]{64}$/`; redeem returns `{company_id, user_id: owner}`; second redeem → `pairing_invalid`.
  - `pairing token: expired is refused` — mint with ttl 1, `update pairing_tokens set expires_at = now() - interval '1 second'` as postgres, redeem → `pairing_invalid`.
  - `pairing token: an agent at money cannot mint, and authenticated users cannot redeem` — both refused.
  - `sync_changes full returns every synced table and a cursor` — `full = true`, `rows.jobs` has the world's job, `cursor` is a number.
  - `sync_changes since returns only what changed, and deletes as gone` — sync, then insert a customer and delete it plus update the job; sync since cursor → `rows.jobs` has the updated job, `gone.customers` has the deleted id, `rows.customers` empty.
  - `sync_changes never skips a transaction that commits late` — open client A (`pool.connect`, `begin`, role authenticated + claims, insert a customer, keep open); as owner insert another customer (commits); sync since c0 → contains the second, not A's; commit A; sync since the returned cursor → contains A's customer.
  - `sync_changes refuses a company the caller can't see` — another owner's company → empty rows or `permission_level` (assert no rows of the other company leak).
  - `import_own_bundle: owner imports into an empty company; refused when not empty or from an agent` — build `p_data` with one customer + one job (fresh uuids) and `p_expected` from `company_summary` semantics (`counts` per bundle table, empty status maps); expect `matches: true`; repeat → `not_empty`; agent at money → refused.

- [ ] **Step 2: Run to see them fail**

Run: `pnpm test:db -- companion`
Expected: FAIL (`function public.put_settings does not exist`, etc.)

- [ ] **Step 3: Write the migration** with the interfaces above. `sync_changes` algorithm:

```sql
cursor := pg_snapshot_xmin(pg_current_snapshot())::text::bigint;
-- full: every row of every bundle table for the company
-- since: ids from audit_events where company_id = p_company and txid >= p_since and txid < cursor,
--        grouped by table_name; rows = current rows with those ids; gone = ids not found
```

Reading goes through RLS (security invoker), so a caller below `look` gets nothing. Add `company_settings` to `health()`'s expectations only if it checks tables by name (it checks RLS generically; no change needed).

- [ ] **Step 4: Apply and run**

Run: `pnpm exec supabase db reset` then `pnpm test:db`
Expected: all db tests pass, including the existing round-trip (bundle now carries `company_settings`).

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261210000008_companion.sql tests/db/companion.test.ts packages/export/src/format.ts docs/EXPORT-FORMAT.md
git commit -F <msgfile>   # "Companion support: settings, pairing tokens, change feed, owner import"
```

### Task 2: `pair` Edge Function

**Files:**
- Create: `supabase/functions/pair/index.ts`
- Modify: `supabase/config.jsonc` (`"functions": { "pair": { "verify_jwt": false } }`)
- Test: `tests/mcp/pair.test.ts`

**Interfaces:**
- Consumes: `public.create_pairing_token`, `public.redeem_pairing_token` (Task 1).
- Produces: `POST {url}/functions/v1/pair` with body `{"token": "<64 hex>"}` →
  - `200 {"access_token","refresh_token","expires_at","user_id","company_id"}`
  - `400 {"error":"pairing_invalid","message"}` for unknown/used/expired/malformed
  - `405` for non-POST; CORS preflight answered.

- [ ] **Step 1: Write the failing tests** (`tests/mcp/pair.test.ts`, using `owner()` and `rest()` from `./helpers.ts`):
  - `pairs a phone as the owner` — mint via `rest(o.token, 'rpc/create_pairing_token', {p_company})`; POST to pair; the returned `access_token` reads `rest(token, 'companies?select=id')` → `[{id: o.companyId}]`; `user_id === o.userId`.
  - `a token works once` — second POST → 400 `pairing_invalid`.
  - `garbage is refused` — `{"token":"nope"}` → 400 `pairing_invalid`.

- [ ] **Step 2: Run to see them fail** — `pnpm test:mcp -- pair` → FAIL (404 from the function URL).

- [ ] **Step 3: Implement** with `npm:@supabase/supabase-js@2` clients from `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`: `rpc('redeem_pairing_token')` → `auth.admin.getUserById` → `auth.admin.generateLink({type:'magiclink', email})` → anon `auth.verifyOtp({type:'magiclink', token_hash: properties.hashed_token})`.

- [ ] **Step 4: Run** — `pnpm test:mcp` → all pass.

- [ ] **Step 5: Commit** — `supabase/functions/pair/index.ts supabase/config.jsonc tests/mcp/pair.test.ts`.

### Task 3: Installer pairs the phone

**Files:**
- Modify: `installer/install.mjs` (deploy `pair` beside `mcp` on cloud; mint a 24 h token after `storageWorks`; summary gains `pairing_code`, `pairing_qr` (path to an SVG) and a note)
- Modify: `package.json` (devDependency `qrcode`)
- Create: `installer/pairing.mjs` — `pairingCode({url, publishableKey, token}): string` and `parsePairingCode(code): {url, key, token}`
- Test: `packages/export/test/`-style unit test at `installer/pairing.test.mjs`? No: put it in `tests/mcp/pairing-code.test.ts` (vitest config already covers `tests/mcp`).

- [ ] **Step 1: Failing test** — `pairingCode` output starts with `ocpair1.`, round-trips through `parsePairingCode`, contains no `+`, `/` or `=`; `parsePairingCode('ocpair2.x')` throws `unsupported pairing code`.
- [ ] **Step 2: Run** — FAIL (module missing).
- [ ] **Step 3: Implement** `installer/pairing.mjs`; in `install.mjs` mint via `POST /rest/v1/rpc/create_pairing_token {p_company, p_ttl_minutes: 1440}` with the service key, write `pairing-qr.svg` next to the working directory with `qrcode.toString(code, {type: 'svg'})`, and log `pair` step `{ok, expires_in_hours: 24}`. Never log the token outside the summary.
- [ ] **Step 4: Run** — `pnpm test:mcp` passes; `node installer/install.mjs --target local --owner-email <test> --company "Test"` summary includes `pairing_code` and the SVG exists.
- [ ] **Step 5: Commit** — installer files, package.json, lockfile, test.

### Task 4: Docs

**Files:**
- Create: `docs/PHONE-CONNECT.md` — pairing code format, `pair` endpoint, `sync_changes` contract and cursor rule, writes through `apply_changes` and `put_settings`, storage paths `<company>/receipts/<expense id>.jpg` and `<company>/jobs/<job id>/photos/<photo id>.jpg`, migration through `import_own_bundle`.
- Modify: `docs/ARCHITECTURE.md` (Phone companion section), `docs/DESIGN_agent-native-selfhosted_20261209.md` ("Decided while building step 3"), `docs/INSTALL-FOR-AGENTS.md` (show the QR to the owner), `README.md` if it lists functions.

- [ ] **Step 1: Write the docs.**
- [ ] **Step 2: Run** `pnpm typecheck && pnpm test && pnpm test:db && pnpm test:mcp` — all pass.
- [ ] **Step 3: Commit.**
