// Writing, reading and checking bundles on disk. Pure file work: the server
// side lives in exportCompany / restoreBundle.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  BUNDLE_FORMAT,
  BUNDLE_FORMAT_VERSION,
  BUNDLE_TABLES,
  REFERENCES,
  type BundleTable,
  type Manifest,
} from './format.ts';

export const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');

export type Rows = Record<string, Record<string, unknown>[]>;

export interface Bundle {
  manifest: Manifest;
  data: Rows;
  files: Map<string, Uint8Array>;
}

export function toJsonl(rows: readonly Record<string, unknown>[]): string {
  return rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
}

export function fromJsonl(text: string): Record<string, unknown>[] {
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

// Files must stay inside the bundle: no absolute paths, no "..".
function safeJoin(root: string, rel: string): string {
  if (rel.startsWith('/') || rel.split('/').some((part) => part === '..' || part === '')) {
    throw new Error(`Unsafe path in bundle: ${rel}`);
  }
  return join(root, ...rel.split('/'));
}

export async function writeBundle(dir: string, bundle: Bundle): Promise<void> {
  await mkdir(join(dir, 'data'), { recursive: true });
  for (const [table, entry] of Object.entries(bundle.manifest.tables)) {
    await writeFile(join(dir, entry.file), toJsonl(bundle.data[table] ?? []), 'utf8');
  }
  for (const [path, bytes] of bundle.files) {
    const target = safeJoin(join(dir, 'files'), path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(bundle.manifest, null, 2) + '\n', 'utf8');
}

export async function readBundle(dir: string): Promise<Bundle> {
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as Manifest;
  const data: Rows = {};
  for (const [table, entry] of Object.entries(manifest.tables)) {
    data[table] = fromJsonl(await readFile(safeJoin(dir, entry.file), 'utf8'));
  }
  const files = new Map<string, Uint8Array>();
  for (const f of manifest.files) {
    files.set(f.path, new Uint8Array(await readFile(safeJoin(join(dir, 'files'), f.path))));
  }
  return { manifest, data, files };
}

export interface Problem {
  kind: 'format' | 'checksum' | 'count' | 'reference' | 'file';
  message: string;
}

// Everything that can be checked without a server: format, checksums, counts,
// that every reference resolves inside the bundle, and that every file the
// rows mention is present.
export function validateBundle(bundle: Bundle): Problem[] {
  const problems: Problem[] = [];
  const { manifest, data, files } = bundle;
  if (manifest.format !== BUNDLE_FORMAT) {
    problems.push({ kind: 'format', message: `Not an export bundle (format "${String(manifest.format)}").` });
    return problems;
  }
  if (manifest.formatVersion > BUNDLE_FORMAT_VERSION) {
    problems.push({ kind: 'format', message: `Bundle format ${manifest.formatVersion} is newer than this tool reads (${BUNDLE_FORMAT_VERSION}).` });
    return problems;
  }

  for (const [table, entry] of Object.entries(manifest.tables)) {
    const rows = data[table] ?? [];
    if (rows.length !== entry.count) problems.push({ kind: 'count', message: `${table}: manifest says ${entry.count} rows, file has ${rows.length}.` });
    if (sha256(toJsonl(rows)) !== entry.sha256) problems.push({ kind: 'checksum', message: `${table}: checksum does not match.` });
  }

  const ids = new Map<BundleTable, Set<string>>();
  for (const t of BUNDLE_TABLES) ids.set(t, new Set((data[t] ?? []).map((r) => String(r.id))));
  for (const ref of REFERENCES) {
    for (const row of data[ref.table] ?? []) {
      const value = row[ref.column];
      if (value != null && !ids.get(ref.target)!.has(String(value))) {
        problems.push({ kind: 'reference', message: `${ref.table} ${String(row.id)}: ${ref.column} points at a ${ref.target} row the bundle lacks.` });
      }
    }
  }

  for (const f of manifest.files) {
    const bytes = files.get(f.path);
    if (!bytes) problems.push({ kind: 'file', message: `Missing file ${f.path}.` });
    else if (sha256(bytes) !== f.sha256) problems.push({ kind: 'checksum', message: `File ${f.path}: checksum does not match.` });
  }
  const listed = new Set(manifest.files.map((f) => f.path));
  for (const path of referencedPaths(data)) {
    if (!listed.has(path)) problems.push({ kind: 'file', message: `A row refers to ${path}, which the bundle does not carry.` });
  }
  return problems;
}

// Every storage path the rows mention.
export function referencedPaths(data: Rows): Set<string> {
  const paths = new Set<string>();
  for (const a of data.attachments ?? []) if (a.storage_path) paths.add(String(a.storage_path));
  for (const e of data.expenses ?? []) if (e.receipt_path) paths.add(String(e.receipt_path));
  for (const i of data.invoices ?? []) for (const p of (i.photo_paths as string[] | undefined) ?? []) paths.add(p);
  return paths;
}

// Re-roots a storage path from one company's folder to another's.
export function rerootPath(path: string, fromCompany: string, toCompany: string): string {
  return path.startsWith(`${fromCompany}/`) ? `${toCompany}/${path.slice(fromCompany.length + 1)}` : `${toCompany}/imported/${path}`;
}

export function rerootRows(data: Rows, fromCompany: string, toCompany: string): Rows {
  const move = (p: unknown) => (typeof p === 'string' && p ? rerootPath(p, fromCompany, toCompany) : p);
  const out: Rows = { ...data };
  out.attachments = (data.attachments ?? []).map((a) => ({ ...a, storage_path: move(a.storage_path) }));
  out.expenses = (data.expenses ?? []).map((e) => ({ ...e, receipt_path: move(e.receipt_path) }));
  out.invoices = (data.invoices ?? []).map((i) => ({ ...i, photo_paths: ((i.photo_paths as string[] | undefined) ?? []).map(move) }));
  return out;
}
