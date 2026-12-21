# Export bundle, format 1

One format covers a full backup, a move between servers (your own server and a
hosted one, either way), and a restore. Imports from other tools don't use it:
an agent reads their export and calls the ordinary create tools.

```
<bundle>/
  manifest.json
  data/<table>.jsonl          one JSON object per line, every column as stored
  files/<storage path>        receipt images, job photos, logos
```

## manifest.json

| Field | Meaning |
|---|---|
| `format` | Always `"open-construction-export"` |
| `formatVersion` | `1`. Readers refuse a newer version than they know |
| `schemaVersion` | The newest database migration on the server that wrote it |
| `exportedAt` | ISO time |
| `company.id` | The source company |
| `company.settings` | Name, currency, time zone, tax, payment terms and methods, contact details, invoice sequence |
| `tables` | Per table: `file`, row `count`, `sha256` of the file |
| `files` | Per file: storage `path`, `bytes`, `sha256` |
| `summary` | Counts per table, and invoice, report, punch and expense totals by status. A restore must reproduce it exactly |

## Tables

In reference order: `work_categories`, `company_settings`, `customers`, `jobs`, `job_tasks`,
`appointments`, `invoices`, `work_reports`, `punches`, `breaks`, `work_marks`,
`expenses`, `invoice_lines`, `work_report_lines`, `attachments`,
`attention_items`. `audit_events` is included as history but not restored,
because event ids are server-wide.

Not exported: the PDFs the `document` function stores under
`<company>/documents/` (an issued document is drawn again from its data, in the
look the business has when it is next drawn), agent connections, devices, pairing tokens. They belong to a
server, not to the business, and some hold secrets.

## Restoring

```sh
node packages/export/src/cli.ts check   --bundle <dir>
node packages/export/src/cli.ts restore --bundle <dir> --company <target> --owner <user id> --dry-run
node packages/export/src/cli.ts restore --bundle <dir> --company <target> --owner <user id>
```

1. **Check** reads the bundle and verifies format, checksums, counts, that every
   reference resolves inside it, and that every file the rows mention is there.
   Nothing touches a server.
2. **Files** upload under the target company's folder (`<company id>/...`).
3. **Rows** go to the database in one call, in one transaction, through the
   privileged import path: issued and paid documents keep their status and
   numbers, open punches stay open. Every row moves to the target company, and
   every person in it becomes the target owner. Ids are kept, so references
   still resolve.
4. **Verify.** The database recomputes the summary and compares it with the
   manifest. Any difference rolls everything back, and the uploaded files are
   removed. `--dry-run` runs all of it and then rolls back on purpose.

The target company must have no customers or jobs yet. Invoice numbering
continues after the highest number restored.

Export and restore read `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` from the
environment.

## From the web desk

Settings has an Export section that builds the same bundle in the browser and
hands it over as one zip, `<business name>-export-<YYYY-MM-DD>/` at the top. A
zip of a bundle's folder from the web desk is the same bundle: unzip it and give
the CLI's `check` and `restore` the folder inside. Issued PDFs aren't in it, and
it isn't encrypted.
