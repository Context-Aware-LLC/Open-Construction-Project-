// The export bundle, built in the browser with the owner's own session. The
// same bundle the CLI's exportCompany writes (packages/export), in the same
// order and with the same checksums; that package can't be imported here (it
// uses node:crypto and node:fs), so the shape is repeated and the stack test
// keeps the two in step.
//
// Rows are read first, with the company's summary read before and after: if
// the books changed in between, the read starts over and nothing has been
// handed to the sink yet. Only a consistent set of rows is written, then the
// files those rows mention, then manifest.json last, so a bundle that is
// missing its manifest is never a bundle that looks whole.
import {
  BUNDLE_FORMAT,
  BUNDLE_FORMAT_VERSION,
  BUNDLE_TABLES,
  COMPANY_SETTINGS,
  HISTORY_TABLES,
  type FileEntry,
  type Manifest,
  type TableEntry,
} from '../../export/src/format.ts';
import { Refusal, all, must, type Ctx, type Row } from './context.ts';
import { sha256Hex } from './sha256.ts';

export { sha256Hex } from './sha256.ts';

export interface ExportFile {
  path: string;
  bytes: Uint8Array;
}

// Where the bundle goes: the desk's zip writer; tests use a Map.
export interface ExportSink {
  add(path: string, bytes: Uint8Array): void | Promise<void>;
}

export interface ExportProgress {
  stage: 'reading' | 'files' | 'finishing' | 'restarting';
  done: number;
  total: number;
}

export class ExportFailed extends Refusal {
  constructor(message: string, hint?: string) {
    super('export_failed', message, hint);
  }
}

const ATTEMPTS = 3;
const BUCKET = 'company-files';
const TABLES: readonly string[] = [...BUNDLE_TABLES, ...HISTORY_TABLES];

function toJsonl(rows: readonly Row[]): string {
  return rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
}

// Every storage path the rows mention.
function referencedPaths(data: Record<string, Row[]>): string[] {
  const paths = new Set<string>();
  for (const a of data.attachments ?? []) if (a.storage_path) paths.add(String(a.storage_path));
  for (const e of data.expenses ?? []) if (e.receipt_path) paths.add(String(e.receipt_path));
  for (const i of data.invoices ?? []) for (const p of (i.photo_paths as string[] | null | undefined) ?? []) paths.add(p);
  return [...paths].sort();
}

export async function exportBooks(ctx: Ctx, sink: ExportSink, onProgress?: (p: ExportProgress) => void, signal?: AbortSignal): Promise<Manifest> {
  const companyId = ctx.company.company_id;
  const step = (p: ExportProgress) => {
    if (signal?.aborted) throw new ExportFailed('The export was cancelled.');
    onProgress?.(p);
  };
  const summary = () => must<unknown>(ctx.db.rpc('owner_company_summary', { p_company: companyId }));

  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    step({ stage: 'reading', done: 0, total: TABLES.length });
    const before = await summary();
    const data: Record<string, Row[]> = {};
    for (const table of TABLES) {
      if (signal?.aborted) throw new ExportFailed('The export was cancelled.');
      try {
        data[table] = await all<Row>((from, to) => ctx.db.from(table).select('*').eq('company_id', companyId).order('id').range(from, to));
      } catch (e) {
        throw new ExportFailed(`Couldn’t read ${table.replace(/_/g, ' ')}: ${(e as Error).message}`, 'Try again; nothing was changed.');
      }
      step({ stage: 'reading', done: Object.keys(data).length, total: TABLES.length });
    }
    const [company] = await must<Row[]>(ctx.db.from('companies').select(COMPANY_SETTINGS.join(', ')).eq('id', companyId));
    const after = await summary();
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      if (attempt === ATTEMPTS) throw new ExportFailed('The books keep changing; try again in a minute');
      step({ stage: 'restarting', done: attempt, total: ATTEMPTS });
      continue;
    }
    if (!company) throw new ExportFailed('The company’s details couldn’t be read.');

    const encoder = new TextEncoder();
    const tables: Record<string, TableEntry> = {};
    for (const table of TABLES) {
      const bytes = encoder.encode(toJsonl(data[table]!));
      const file = `data/${table}.jsonl`;
      tables[table] = { file, count: data[table]!.length, sha256: sha256Hex(bytes) };
      await sink.add(file, bytes);
    }

    const paths = referencedPaths(data);
    const files: FileEntry[] = [];
    for (const path of paths) {
      step({ stage: 'files', done: files.length, total: paths.length });
      const bytes = await download(ctx, path);
      files.push({ path, bytes: bytes.byteLength, sha256: sha256Hex(bytes) });
      await sink.add(`files/${path}`, bytes);
    }
    step({ stage: 'files', done: paths.length, total: paths.length });

    step({ stage: 'finishing', done: 0, total: 1 });
    const settings: Record<string, unknown> = {};
    for (const key of COMPANY_SETTINGS) settings[key] = company[key] ?? null;
    const manifest: Manifest = {
      format: BUNDLE_FORMAT,
      formatVersion: BUNDLE_FORMAT_VERSION,
      // The migration table isn't readable with an owner's session.
      schemaVersion: 'unknown',
      exportedAt: new Date().toISOString(),
      company: { id: companyId, settings },
      tables,
      files,
      summary: after,
    };
    await sink.add('manifest.json', encoder.encode(JSON.stringify(manifest, null, 2) + '\n'));
    step({ stage: 'finishing', done: 1, total: 1 });
    return manifest;
  }
  throw new ExportFailed('The books keep changing; try again in a minute');
}

async function download(ctx: Ctx, path: string): Promise<Uint8Array> {
  if (!ctx.db.storage) throw new ExportFailed(`Couldn’t load ${path}: this connection can’t read files.`);
  const { data, error } = await ctx.db.storage.from(BUCKET).download(path);
  if (error || !data) {
    throw new ExportFailed(`A file the books mention is missing from storage: ${path}`, error?.message ?? 'Restore it, or remove the record that points at it.');
  }
  return new Uint8Array(await data.arrayBuffer());
}
