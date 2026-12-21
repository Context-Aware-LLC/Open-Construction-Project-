// The export built in the browser (packages/client) against the one the CLI
// writes (packages/export): the same bundle, the same checksums, the same
// summary, and one a restore accepts.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { exportBooks, type ExportSink } from '../../packages/client/src/index.ts';
import { exportCompany, readBundle, restoreBundle, validateBundle } from '../../packages/export/src/index.ts';
import { as, pool } from '../db/helpers.ts';
import { API, connect, deskCtx, owner, publishable, rest, serviceKey } from './helpers.ts';

const dirs: string[] = [];
afterAll(async () => {
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
  await pool.end();
});

async function upload(token: string, path: string, bytes: Uint8Array, type: string) {
  const res = await fetch(`${API}/storage/v1/object/company-files/${path}`, {
    method: 'POST',
    headers: { apikey: publishable, Authorization: `Bearer ${token}`, 'Content-Type': type },
    body: bytes as Uint8Array<ArrayBuffer>,
  });
  if (!res.ok) throw new Error(`upload ${path}: ${res.status} ${await res.text()}`);
}

async function books() {
  const o = await owner('Export Co');
  const job_id = (await rest(o.token, 'jobs', { company_id: o.companyId, name: 'Kitchen', hourly_rate: 50 }))[0].id;
  const first = Date.parse('2026-01-01T00:00:00Z');
  const punches = Array.from({ length: 1200 }, (_, i) => ({
    company_id: o.companyId,
    job_id,
    start_at: new Date(first + i * 2 * 3_600_000).toISOString(),
    end_at: new Date(first + (i * 2 + 1) * 3_600_000).toISOString(),
    status: 'clocked-out',
  }));
  for (let i = 0; i < punches.length; i += 400) await rest(o.token, 'punches', punches.slice(i, i + 400));

  const receiptPath = `${o.companyId}/receipts/r1.jpg`;
  await upload(o.token, receiptPath, new Uint8Array([255, 216, 255, 1, 2, 3, 0, 250]), 'image/jpeg');
  const [expense] = await rest(o.token, 'expenses', { company_id: o.companyId, job_id, amount: 63.18, merchant: 'Lumber yard', spent_at: new Date().toISOString(), source: 'receipt', receipt_path: receiptPath });
  await rest(o.token, 'attachments', { company_id: o.companyId, kind: 'receipt', expense_id: expense.id, storage_path: receiptPath, content_type: 'image/jpeg' });

  const photoPath = `${o.companyId}/jobs/${job_id}/one.png`;
  await upload(o.token, photoPath, new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9, 9]), 'image/png');
  await rest(o.token, 'attachments', { company_id: o.companyId, kind: 'job_photo', job_id, storage_path: photoPath, content_type: 'image/png' });

  const logoPath = `${o.companyId}/logo/logo.png`;
  await upload(o.token, logoPath, new Uint8Array([137, 80, 78, 71, 1, 1, 1, 1]), 'image/png');
  await rest(o.token, 'attachments', { company_id: o.companyId, kind: 'logo', storage_path: logoPath, content_type: 'image/png' });
  return o;
}

// The sink the desk's zip writer stands in for, written out as a bundle folder.
async function exportTo(o: Awaited<ReturnType<typeof owner>>) {
  const dir = await mkdtemp(join(tmpdir(), 'oc-desk-export-'));
  dirs.push(dir);
  const sink: ExportSink = {
    async add(path, bytes) {
      const target = path.startsWith('files/') || path.startsWith('data/') || path === 'manifest.json' ? join(dir, ...path.split('/')) : null;
      if (!target) throw new Error(`unexpected path ${path}`);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
    },
  };
  const manifest = await exportBooks(await deskCtx(o), sink);
  return { dir, manifest };
}

describe('exportBooks', () => {
  it('writes a bundle that checks, holding the same books as the CLI’s export', async () => {
    const o = await books();
    const { dir, manifest } = await exportTo(o);

    const bundle = await readBundle(dir);
    expect(validateBundle(bundle)).toEqual([]);
    expect(bundle.manifest.tables.punches!.count).toBe(1200);
    expect(bundle.manifest.files.map((f) => f.path).sort()).toEqual([`${o.companyId}/jobs/${bundle.data.attachments!.find((a) => a.kind === 'job_photo')!.job_id}/one.png`, `${o.companyId}/logo/logo.png`, `${o.companyId}/receipts/r1.jpg`].sort());

    const cli = await exportCompany({ url: API, serviceKey }, o.companyId);
    expect(manifest.tables).toEqual(cli.manifest.tables);
    expect(manifest.files).toEqual(cli.manifest.files);
    expect(manifest.summary).toEqual(cli.manifest.summary);
    expect(manifest.company).toEqual(cli.manifest.company);
    expect(JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))).toEqual(manifest);
  });

  it('restores into an empty company as a dry run', async () => {
    const o = await books();
    const { dir } = await exportTo(o);
    // Record ids are kept, so the source has to go first, as in a move to another server.
    await as('postgres', async (q) => {
      await q(`select set_config('app.import', 'on', true)`);
      await q(`delete from companies where id = $1`, [o.companyId]);
    });
    const target = await owner('Second Co');
    const report = await restoreBundle({ url: API, serviceKey }, await readBundle(dir), { targetCompanyId: target.companyId, ownerUserId: target.userId, dryRun: true });
    expect(report).toMatchObject({ ok: true, dryRun: true, problems: [] });
  });

  it('is refused to an agent', async () => {
    const o = await owner();
    const a = await connect(o, 'money');
    const asAgent = await deskCtx({ ...o, token: a.token });
    const written: string[] = [];
    await expect(exportBooks(asAgent, { add: (p) => void written.push(p) })).rejects.toMatchObject({ code: 'not_allowed' });
    expect(written).toEqual([]);
  });
});
