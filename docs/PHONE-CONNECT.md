# Connecting a phone

A phone companion (Pocket Secretary in companion mode, or any app that speaks
this contract) works against the owner's own server. It keeps a copy of the
business on the phone so clock-ins and receipts work with no signal, and
syncs when it can.

## Pairing

The owner gets a **pairing code** at the end of an install (and any time from
the web desk: Settings, "Connect a phone"). It is one string, shown as a QR code:

```
ocpair1.<base64url of {"url": "<server url>", "key": "<publishable key>", "token": "<64 hex>"}>
```

The phone reads it, then:

```http
POST <url>/functions/v1/pair
Content-Type: application/json

{"token": "<64 hex>"}
```

| Status | Body |
|---|---|
| `200` | `{"access_token", "refresh_token", "expires_at", "user_id", "company_id"}`: an ordinary owner session |
| `400` | `{"error": "pairing_invalid", ...}`: unknown, used or expired |

A token works once. The installer's lasts 24 hours; one the owner makes lasts
an hour (`create_pairing_token(company, minutes)`, owner only, never an
agent). The server stores only its hash. The phone keeps the session and
refreshes it like any Supabase client; signing in with the emailed code works
too.

The phone is a first-party session: it acts at the owner's full level, and
the database holds it to every rule, the billing lock included.

## Reading: the change feed

```sql
select sync_changes(company, since)   -- rpc/sync_changes {p_company, p_since}
```

- `since` null: everything. Returns `{"cursor", "full": true, "company",
  "memberships", "rows": {table: [rows]}, "gone": {}}`.
- `since` = the last cursor: only rows changed since, and the ids of rows
  deleted since under `gone`.

Tables are the export bundle's (see [EXPORT-FORMAT.md](EXPORT-FORMAT.md)),
including `company_settings`. Rows are the current rows, as stored.

The cursor is a transaction id: the oldest transaction still running when the
feed was read. Everything before it has finished, so a sync never misses a
change that committed late. A long-running transaction holds the cursor back
until it ends; the phone just sees those changes on a later sync.

Keep the cursor only after the whole response is stored. Asking again with the
same cursor is always safe.

## Writing

- Records: `apply_changes(company, ops)`, the same call agents use
  ([ARCHITECTURE.md](ARCHITECTURE.md#agent-interface)). One call is one
  transaction. The phone makes its own ids (UUIDs) and sends inserts with
  `if_absent`, so replaying a queued write after a lost reply never makes a
  duplicate.
- App-only settings: `put_settings(company, {"key": value, ...})`; `null`
  removes a key. Keys match `^[a-z][a-z0-9_./-]{0,99}$`.
- Billing fields on punches and expenses (`billing_status`, `invoice_id`,
  `report_id`) move with documents: adding an invoice line claims the item,
  issuing, paying and voiding carry it. Don't write them directly, except
  marking unbilled work paid on the spot and back.
- A refused write comes back with a short code as the message (for example
  `billing_lock`) and the reason in `details`. Show it to the person; never
  drop it.

## Being woken

The server cannot push to the app, so the phone registers its push token with
the [relay](../relay/README.md) and writes the id and secret it gets back into
its own row of `devices` (`relay_device_id`, `relay_secret`). The server pings
when an urgent attention item goes unacknowledged. The push says only how many
items wait; the phone reads them from the feed (`attention_items`) and clears
one with `acknowledge_attention(item, resolve)`. On disconnect it revokes at
the relay and sets `revoked_at`.

## Files

One private bucket, `company-files`; the first folder is the company id.

| What | Path |
|---|---|
| Receipt image | `<company>/receipts/<expense id>.jpg` |
| Job photo | `<company>/jobs/<job id>/photos/<photo id>.jpg` |

Record each file in `attachments` and, for a receipt, the expense's
`receipt_path`.

## Moving a business in

To move a business from another backend (Pocket Secretary's cloud), the phone
builds an export bundle in the [export format](EXPORT-FORMAT.md), uploads its
files, and calls:

```sql
select import_own_bundle(company, company_settings, data, expected, dry_run)
```

Owner only, never an agent, and only into a company with no customers or jobs
yet. It runs the privileged restore path: issued and paid history keeps its
status and numbers, open punches stay open. `expected` is the summary the
bundle claims; any difference rolls everything back. Run it with
`dry_run = true` first: it does everything and then rolls back.
