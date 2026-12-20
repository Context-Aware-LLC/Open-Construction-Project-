// Phase 1's completion gate: a fresh install can hold a customer, job, punches,
// expenses with receipts and invoices in every state, export all of it, lose
// the company, restore the bundle elsewhere, and come back with the same
// numbers, the same history and the billing lock still holding.
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  downloadFile,
  exportCompany,
  readBundle,
  restoreBundle,
  sha256,
  toJsonl,
  uploadFile,
  validateBundle,
  writeBundle,
  type Bundle,
  type ServerConfig,
} from '../../packages/export/src/index.ts';
import { as, draftInvoiceWithPunch, failure, finishedPunch, makeUser, one, pool, rows, world, type World } from './helpers.ts';

function localServer(): ServerConfig {
  if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY) {
    return { url: process.env.SUPABASE_URL, serviceKey: process.env.SUPABASE_SERVICE_KEY };
  }
  // The repo's CLI run with this Node: pnpm's Windows shim breaks under npx.
  const cli = join(dirname(createRequire(import.meta.url).resolve('supabase/package.json')), 'dist', 'supabase.js');
  const out = execFileSync(process.execPath, [cli, 'status', '-o', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const status = JSON.parse(out) as Record<string, string>;
  return { url: status.API_URL!, serviceKey: status.SECRET_KEY ?? status.SERVICE_ROLE_KEY! };
}

let cfg: ServerConfig;
let dir: string;
let w: World;
let bundle: Bundle;
const receipt = new TextEncoder().encode('fake receipt image bytes');

beforeAll(async () => {
  cfg = localServer();
  dir = await mkdtemp(join(tmpdir(), 'oc-bundle-'));
  w = await world();

  // A paid invoice, a sent one, a draft, an open punch and unbilled work.
  const paid = await draftInvoiceWithPunch(w.owner, w, await finishedPunch(w.owner, w.companyId, w.jobId));
  await one(w.owner, `update invoices set status = 'sent' where id = $1`, [paid]);
  await one(w.owner, `update invoices set status = 'paid' where id = $1`, [paid]);
  const sent = await draftInvoiceWithPunch(w.owner, w, await finishedPunch(w.owner, w.companyId, w.jobId));
  await one(w.owner, `update invoices set status = 'sent', notes = 'Check payable to Test Co' where id = $1`, [sent]);
  await draftInvoiceWithPunch(w.owner, w, await finishedPunch(w.owner, w.companyId, w.jobId));
  await finishedPunch(w.owner, w.companyId, w.jobId);
  await one(w.owner, `insert into punches (company_id, job_id, start_at) values ($1, $2, now())`, [w.companyId, w.jobId]);

  const receiptPath = `${w.companyId}/receipts/r1.jpg`;
  await uploadFile(cfg, receiptPath, receipt, 'image/jpeg');
  await as(w.owner, async (q) => {
    const [e] = await q<{ id: string }>(
      `insert into expenses (company_id, job_id, amount, merchant, spent_at, source, receipt_path) values ($1, $2, 63.18, 'Lumber yard', now(), 'receipt', $3) returning id`,
      [w.companyId, w.jobId, receiptPath]
    );
    await q(`insert into attachments (company_id, kind, expense_id, storage_path, content_type) values ($1, 'receipt', $2, $3, 'image/jpeg')`, [
      w.companyId,
      e!.id,
      receiptPath,
    ]);
  });
  await one(w.owner, `insert into appointments (company_id, customer_id, job_id, date, half, source) values ($1, $2, $3, '2026-12-15', 'morning', 'web')`, [
    w.companyId,
    w.customerId,
    w.jobId,
  ]);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
  await pool.end();
});

describe('export → restore round trip', () => {
  it('exports a bundle that checks clean on disk', async () => {
    bundle = await exportCompany(cfg, w.companyId);
    await writeBundle(dir, bundle);
    const reread = await readBundle(dir);
    expect(validateBundle(reread)).toEqual([]);
    expect(reread.manifest.tables.invoices!.count).toBe(3);
    expect(reread.manifest.tables.punches!.count).toBe(5);
    expect(reread.manifest.files).toHaveLength(1);
    bundle = reread;
  });

  it('catches a tampered or incomplete bundle before touching a server', () => {
    const tampered: Bundle = { ...bundle, data: { ...bundle.data, invoices: bundle.data.invoices!.map((i) => ({ ...i, total: 1 })) } };
    expect(validateBundle(tampered).map((p) => p.kind)).toContain('checksum');
    const orphan: Bundle = { ...bundle, data: { ...bundle.data, customers: [] }, manifest: { ...bundle.manifest } };
    expect(validateBundle(orphan).some((p) => p.kind === 'reference')).toBe(true);
  });

  it('restores into a new company with the same numbers, statuses and files', async () => {
    // The source goes away: a move to another server. Only the privileged
    // path can delete a company with paid history.
    await as('postgres', async (q) => {
      await q(`select set_config('app.import', 'on', true)`);
      await q(`delete from companies where id = $1`, [w.companyId]);
    });

    const ownerId = await makeUser('new-owner');
    const owner = { userId: ownerId };
    const { create_company: target } = await one<{ create_company: string }>(owner, `select create_company('Placeholder')`);

    const dry = await restoreBundle(cfg, bundle, { targetCompanyId: target, ownerUserId: ownerId, dryRun: true });
    expect(dry.ok).toBe(true);
    expect(await rows(owner, `select id from invoices where company_id = $1`, [target])).toEqual([]);

    const done = await restoreBundle(cfg, bundle, { targetCompanyId: target, ownerUserId: ownerId });
    expect(done).toMatchObject({ ok: true, filesUploaded: 1 });

    const invoices = await rows<{ status: string; number: number | null; total: string }>(
      owner,
      `select status, number, total from invoices where company_id = $1 order by number nulls last`,
      [target]
    );
    expect(invoices).toEqual([
      { status: 'paid', number: 1, total: '375.00' },
      { status: 'sent', number: 2, total: '375.00' },
      { status: 'draft', number: null, total: '375.00' },
    ]);
    expect((await one<{ name: string }>(owner, `select name from companies where id = $1`, [target])).name).toBe('Test Co');
    expect(await one(owner, `select count(*)::int as open from punches where company_id = $1 and end_at is null`, [target])).toEqual({ open: 1 });
    // Every restored row belongs to the new owner.
    expect(await rows(owner, `select distinct user_id from punches where company_id = $1`, [target])).toEqual([{ user_id: ownerId }]);

    // The receipt moved under the new company's folder, bytes intact.
    const { receipt_path } = await one<{ receipt_path: string }>(owner, `select receipt_path from expenses where company_id = $1`, [target]);
    expect(receipt_path).toBe(`${target}/receipts/r1.jpg`);
    expect(new TextDecoder().decode(await downloadFile(cfg, receipt_path))).toBe('fake receipt image bytes');

    // The billing lock holds on restored history, and numbering continues.
    const paidPunch = await one<{ id: string }>(owner, `select id from punches where company_id = $1 and billing_status = 'paid'`, [target]);
    expect(await failure(one(owner, `update punches set notes = 'x' where id = $1`, [paidPunch.id]))).toBe('billing_locked');
    const { invoice_sequence } = await one<{ invoice_sequence: number }>(owner, `select invoice_sequence from companies where id = $1`, [target]);
    expect(invoice_sequence).toBe(2);

    // A restored web booking doesn't ring the phone again.
    expect(await rows(owner, `select id from attention_items where company_id = $1 and kind = 'new_booking'`, [target])).toHaveLength(1);

    // A second restore into the same company is refused.
    expect(await failure(restoreBundle(cfg, bundle, { targetCompanyId: target, ownerUserId: ownerId }))).toMatch(/not_empty|Restore into a company/);
  });

  it('an older bundle, from before “sent to customer” was recorded, counts issued documents as sent when they were issued', async () => {
    const source = await world();
    const inv = await draftInvoiceWithPunch(source.owner, source, await finishedPunch(source.owner, source.companyId, source.jobId));
    await one(source.owner, `update invoices set status = 'sent' where id = $1`, [inv]);
    await draftInvoiceWithPunch(source.owner, source, await finishedPunch(source.owner, source.companyId, source.jobId));
    const fresh = await exportCompany(cfg, source.companyId);
    expect(fresh.data.invoices!.every((i) => 'delivered_at' in i && i.delivered_at === null)).toBe(true);
    const invoices = fresh.data.invoices!.map(({ delivered_at: _, ...rest }) => rest);
    const legacy: Bundle = {
      ...fresh,
      data: { ...fresh.data, invoices },
      manifest: { ...fresh.manifest, tables: { ...fresh.manifest.tables, invoices: { ...fresh.manifest.tables.invoices!, sha256: sha256(toJsonl(invoices)) } } },
    };
    await as('postgres', async (q) => {
      await q(`select set_config('app.import', 'on', true)`);
      await q(`delete from companies where id = $1`, [source.companyId]);
    });

    const ownerId = await makeUser('owner-legacy');
    const owner = { userId: ownerId };
    const { create_company: target } = await one<{ create_company: string }>(owner, `select create_company('Legacy')`);
    expect((await restoreBundle(cfg, legacy, { targetCompanyId: target, ownerUserId: ownerId })).ok).toBe(true);
    expect(await rows(owner, `select status, delivered_at = issued_at as sent_when_issued, delivered_at is null as unsent from invoices where company_id = $1 order by status desc`, [target])).toEqual([
      { status: 'sent', sent_when_issued: true, unsent: false },
      { status: 'draft', sent_when_issued: null, unsent: true },
    ]);
  });

  it('rolls everything back when the result does not match the manifest', async () => {
    const source = await world();
    await draftInvoiceWithPunch(source.owner, source, await finishedPunch(source.owner, source.companyId, source.jobId));
    const fresh = await exportCompany(cfg, source.companyId);
    await as('postgres', async (q) => {
      await q(`select set_config('app.import', 'on', true)`);
      await q(`delete from companies where id = $1`, [source.companyId]);
    });

    const ownerId = await makeUser('owner-3');
    const owner = { userId: ownerId };
    const { create_company: target } = await one<{ create_company: string }>(owner, `select create_company('Other')`);
    // Same rows, but a summary claiming a different invoice total.
    const summary = structuredClone(fresh.manifest.summary) as { invoices: { draft: { total: string } } };
    summary.invoices.draft.total = '999.00';
    const lying: Bundle = { ...fresh, manifest: { ...fresh.manifest, summary } };
    expect(await failure(restoreBundle(cfg, lying, { targetCompanyId: target, ownerUserId: ownerId }))).toMatch(/verify_failed/);
    expect(await rows(owner, `select id from customers where company_id = $1`, [target])).toEqual([]);
    expect(await rows(owner, `select id from punches where company_id = $1`, [target])).toEqual([]);

    // The honest bundle then restores cleanly into the same company.
    expect((await restoreBundle(cfg, fresh, { targetCompanyId: target, ownerUserId: ownerId })).ok).toBe(true);
  });
});
