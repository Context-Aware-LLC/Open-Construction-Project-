// Export a company from a server into a bundle, and restore a bundle into a
// company on a server. Both go over the HTTP API with the service role key.
import {
  BUNDLE_FORMAT,
  BUNDLE_FORMAT_VERSION,
  BUNDLE_TABLES,
  COMPANY_SETTINGS,
  HISTORY_TABLES,
  type FileEntry,
  type Manifest,
} from './format.ts';
import { referencedPaths, rerootPath, rerootRows, sha256, toJsonl, validateBundle, type Bundle, type Problem, type Rows } from './bundle.ts';
import { downloadFile, removeFiles, rpc, selectAll, uploadFile, type ServerConfig } from './server.ts';

export async function exportCompany(cfg: ServerConfig, companyId: string): Promise<Bundle> {
  const [company] = await selectAll(cfg, 'companies', `id=eq.${companyId}`);
  if (!company) throw new Error(`No company ${companyId} on this server.`);

  const data: Rows = {};
  for (const table of [...BUNDLE_TABLES, ...HISTORY_TABLES]) {
    data[table] = await selectAll(cfg, table, `company_id=eq.${companyId}`);
  }

  const files = new Map<string, Uint8Array>();
  const entries: FileEntry[] = [];
  for (const path of [...referencedPaths(data)].sort()) {
    const bytes = await downloadFile(cfg, path);
    files.set(path, bytes);
    entries.push({ path, bytes: bytes.byteLength, sha256: sha256(bytes) });
  }

  const settings: Record<string, unknown> = {};
  for (const key of COMPANY_SETTINGS) settings[key] = company[key] ?? null;

  const manifest: Manifest = {
    format: BUNDLE_FORMAT,
    formatVersion: BUNDLE_FORMAT_VERSION,
    schemaVersion: (await rpc<{ schema_version: string | null }>(cfg, 'health', {})).schema_version ?? 'unknown',
    exportedAt: new Date().toISOString(),
    company: { id: companyId, settings },
    tables: Object.fromEntries(
      Object.entries(data).map(([table, rows]) => [table, { file: `data/${table}.jsonl`, count: rows.length, sha256: sha256(toJsonl(rows)) }])
    ),
    files: entries,
    summary: await rpc(cfg, 'company_summary', { p_company: companyId }),
  };
  return { manifest, data, files };
}

export interface RestoreOptions {
  targetCompanyId: string;
  ownerUserId: string;
  dryRun?: boolean;
}

export interface RestoreReport {
  ok: boolean;
  dryRun: boolean;
  problems: Problem[];
  server?: unknown;
  filesUploaded: number;
}

// Checks the bundle, uploads its files under the target company, then hands
// every row to the database in one transaction that verifies the result
// against the manifest's summary before committing. If the database refuses,
// the uploaded files are removed again, so a failed restore leaves nothing.
export async function restoreBundle(cfg: ServerConfig, bundle: Bundle, opts: RestoreOptions): Promise<RestoreReport> {
  const problems = validateBundle(bundle);
  if (problems.length) return { ok: false, dryRun: !!opts.dryRun, problems, filesUploaded: 0 };

  const from = bundle.manifest.company.id;
  const to = opts.targetCompanyId;
  const data = rerootRows(bundle.data, from, to);

  const uploaded: string[] = [];
  if (!opts.dryRun) {
    for (const f of bundle.manifest.files) {
      const target = rerootPath(f.path, from, to);
      await uploadFile(cfg, target, bundle.files.get(f.path)!);
      uploaded.push(target);
    }
  }

  const tables: Rows = {};
  for (const t of BUNDLE_TABLES) tables[t] = data[t] ?? [];
  try {
    const server = await rpc(cfg, 'import_bundle', {
      p_company: to,
      p_owner: opts.ownerUserId,
      p_company_settings: bundle.manifest.company.settings,
      p_data: tables,
      p_expected: bundle.manifest.summary,
      p_dry_run: !!opts.dryRun,
    });
    return { ok: true, dryRun: !!opts.dryRun, problems: [], server, filesUploaded: uploaded.length };
  } catch (err) {
    await removeFiles(cfg, uploaded).catch(() => undefined);
    throw err;
  }
}
