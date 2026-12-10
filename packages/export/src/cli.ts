#!/usr/bin/env node
// Export and restore from the command line, written for an agent to run.
//
//   node packages/export/src/cli.ts export  --company <id> --out <dir>
//   node packages/export/src/cli.ts check   --bundle <dir>
//   node packages/export/src/cli.ts restore --bundle <dir> --company <target id> --owner <user id> [--dry-run]
//
// Reads SUPABASE_URL and SUPABASE_SERVICE_KEY from the environment; never
// prints the key. Prints one JSON object on success, and exits non-zero with a
// JSON error otherwise.
import { readBundle, validateBundle, writeBundle } from './bundle.ts';
import { exportCompany, restoreBundle } from './transfer.ts';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function need(name: string): string {
  const v = arg(name);
  if (!v) throw new Error(`Missing --${name}`);
  return v;
}

function server() {
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !serviceKey) throw new Error('Set SUPABASE_URL and SUPABASE_SERVICE_KEY.');
  return { url: url.replace(/\/$/, ''), serviceKey };
}

async function main(): Promise<unknown> {
  const command = process.argv[2];
  if (command === 'export') {
    const bundle = await exportCompany(server(), need('company'));
    const out = need('out');
    await writeBundle(out, bundle);
    return { ok: true, out, tables: Object.fromEntries(Object.entries(bundle.manifest.tables).map(([t, e]) => [t, e.count])), files: bundle.manifest.files.length };
  }
  if (command === 'check') {
    const problems = validateBundle(await readBundle(need('bundle')));
    return { ok: problems.length === 0, problems };
  }
  if (command === 'restore') {
    const bundle = await readBundle(need('bundle'));
    return restoreBundle(server(), bundle, { targetCompanyId: need('company'), ownerUserId: need('owner'), dryRun: process.argv.includes('--dry-run') });
  }
  throw new Error('Usage: cli.ts export|check|restore (see the header of this file).');
}

main().then(
  (result) => {
    console.log(JSON.stringify(result, null, 2));
    if ((result as { ok?: boolean }).ok === false) process.exit(1);
  },
  (err: Error) => {
    console.error(JSON.stringify({ ok: false, error: err.message }));
    process.exit(1);
  }
);
