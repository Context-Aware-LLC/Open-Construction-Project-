import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { BUNDLE_TABLES, HISTORY_TABLES, type Manifest } from '../../export/src/format.ts';
import type { Ctx } from '../src/context.ts';
import { ExportFailed, exportBooks, type ExportProgress, type ExportSink } from '../src/exporter.ts';
import { sha256Hex } from '../src/sha256.ts';

const node = (d: Uint8Array | string) => createHash('sha256').update(d).digest('hex');

describe('sha256Hex', () => {
  it('matches the known vectors', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  });

  it('matches node:crypto at every length around a block edge, strings in UTF-8', () => {
    for (let n = 0; n <= 200; n++) {
      const bytes = new Uint8Array(n).map((_, i) => (i * 31 + n) & 255);
      expect(sha256Hex(bytes)).toBe(node(bytes));
    }
    expect(sha256Hex('Zoë – 日本語 😀')).toBe(node('Zoë – 日本語 😀'));
  });

  it('matches node:crypto on 1 MB', () => {
    const big = new Uint8Array(1_000_000).map((_, i) => (i * 7 + (i >> 8)) & 255);
    expect(sha256Hex(big)).toBe(node(big));
  });
});

// A fake database: tables of rows, the PostgREST paging the desk uses, the
// owner's summary, and the storage bucket.
function fake(opts: { rows?: Record<string, Record<string, unknown>[]>; files?: Record<string, string>; summaries?: unknown[] }) {
  const rows: Record<string, Record<string, unknown>[]> = { companies: [{ id: 'c1', name: 'Co' }], ...opts.rows };
  const files = opts.files ?? {};
  const summaries = [...(opts.summaries ?? [{ n: 1 }])];
  const reads: string[] = [];
  const db = {
    from(table: string) {
      let filtered: Record<string, unknown>[] = rows[table] ?? [];
      const q: any = {
        select: () => q,
        eq: (column: string, value: unknown) => ((filtered = filtered.filter((r) => r[column] === value)), q),
        order: () => ((filtered = [...filtered].sort((a, b) => (a.id! < b.id! ? -1 : 1))), q),
        range: (from: number, to: number) => {
          reads.push(`${table}:${from}-${to}`);
          filtered = filtered.slice(from, to + 1);
          return q;
        },
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: filtered, error: null }).then(ok),
      };
      return q;
    },
    rpc: async (fn: string) => {
      if (fn !== 'owner_company_summary') throw new Error(`unexpected rpc ${fn}`);
      return { data: summaries.length > 1 ? summaries.shift() : summaries[0], error: null };
    },
    storage: {
      from: () => ({
        download: async (path: string) =>
          path in files ? { data: new Blob([files[path]!]), error: null } : { data: null, error: { message: 'Object not found' } },
      }),
    },
    functions: { invoke: async () => ({ data: null, error: null }) },
  };
  return { ctx: { db, company: { company_id: 'c1', name: 'Co', currency: 'USD', time_zone: 'UTC', level: 'money', connection_id: null }, userId: 'u', now: new Date() } as unknown as Ctx, reads };
}

function sink() {
  const out = new Map<string, Uint8Array>();
  const s: ExportSink = { add: (path, bytes) => void out.set(path, bytes) };
  return { out, s };
}

const text = (b: Uint8Array) => new TextDecoder().decode(b);
const lines = (b: Uint8Array) => text(b).split('\n').filter(Boolean).map((l) => JSON.parse(l));

const rowsFor = (n: number, extra: (i: number) => Record<string, unknown> = () => ({})) =>
  Array.from({ length: n }, (_, i) => ({ id: `id-${String(i).padStart(5, '0')}`, company_id: 'c1', ...extra(i) }));

describe('exportBooks', () => {
  it('writes every table, its files and a manifest that matches them', async () => {
    const { ctx } = fake({
      rows: {
        customers: rowsFor(3),
        expenses: rowsFor(2, (i) => ({ receipt_path: `c1/receipts/r${i}.jpg` })),
        attachments: rowsFor(1, () => ({ storage_path: 'c1/jobs/p.jpg' })),
        invoices: rowsFor(1, () => ({ photo_paths: ['c1/jobs/p.jpg', 'c1/jobs/q.jpg'] })),
        companies: [{ id: 'c1', name: 'Co', currency: 'USD', tax_rate: 0.1 }],
        audit_events: rowsFor(2),
      },
      files: { 'c1/receipts/r0.jpg': 'zero', 'c1/receipts/r1.jpg': 'one', 'c1/jobs/p.jpg': 'pee', 'c1/jobs/q.jpg': 'queue' },
      summaries: [{ money: 12 }],
    });
    const { out, s } = sink();
    const manifest = await exportBooks(ctx, s);

    expect([...out.keys()].at(-1)).toBe('manifest.json');
    expect(JSON.parse(text(out.get('manifest.json')!)) as Manifest).toEqual(manifest);
    expect(Object.keys(manifest.tables)).toEqual([...BUNDLE_TABLES, ...HISTORY_TABLES]);
    for (const [table, entry] of Object.entries(manifest.tables)) {
      const bytes = out.get(entry.file)!;
      expect(entry.file).toBe(`data/${table}.jsonl`);
      expect(entry.count).toBe(lines(bytes).length);
      expect(entry.sha256).toBe(node(bytes));
    }
    expect(manifest.tables.customers!.count).toBe(3);
    expect(manifest.files.map((f) => f.path)).toEqual(['c1/jobs/p.jpg', 'c1/jobs/q.jpg', 'c1/receipts/r0.jpg', 'c1/receipts/r1.jpg']);
    for (const f of manifest.files) {
      const bytes = out.get(`files/${f.path}`)!;
      expect(f.bytes).toBe(bytes.byteLength);
      expect(f.sha256).toBe(node(bytes));
    }
    expect(manifest.summary).toEqual({ money: 12 });
    expect(manifest.company.id).toBe('c1');
    expect(manifest.company.settings.name).toBe('Co');
    expect(manifest.company.settings.phone).toBeNull();
  });

  it('pages past 1,000 rows and keeps them in id order', async () => {
    const { ctx, reads } = fake({ rows: { punches: rowsFor(2_345) } });
    const { out, s } = sink();
    const manifest = await exportBooks(ctx, s);
    expect(manifest.tables.punches!.count).toBe(2_345);
    const ids = lines(out.get('data/punches.jsonl')!).map((r) => r.id as string);
    expect(ids).toEqual([...ids].sort());
    expect(reads.filter((r) => r.startsWith('punches:'))).toEqual(['punches:0-999', 'punches:1000-1999', 'punches:2000-2999']);
  });

  it('names a receipt missing from storage and writes no manifest', async () => {
    const { ctx } = fake({ rows: { expenses: rowsFor(1, () => ({ receipt_path: 'c1/receipts/gone.jpg' })) } });
    const { out, s } = sink();
    const err = await exportBooks(ctx, s).catch((e) => e);
    expect(err).toBeInstanceOf(ExportFailed);
    expect(err.code).toBe('export_failed');
    expect(err.message).toContain('c1/receipts/gone.jpg');
    expect(out.has('manifest.json')).toBe(false);
  });

  it('starts over once when the books changed while reading, then succeeds', async () => {
    const { ctx } = fake({ rows: { customers: rowsFor(1) }, summaries: [{ v: 1 }, { v: 2 }, { v: 2 }, { v: 2 }] });
    const { out, s } = sink();
    const stages: ExportProgress['stage'][] = [];
    const manifest = await exportBooks(ctx, s, (p) => void stages.push(p.stage));
    expect(manifest.summary).toEqual({ v: 2 });
    expect(stages.filter((x) => x === 'restarting')).toHaveLength(1);
    expect(out.has('manifest.json')).toBe(true);
  });

  it('gives up after three changes in a row', async () => {
    const { ctx } = fake({ summaries: Array.from({ length: 12 }, (_, i) => ({ v: i })) });
    const { out, s } = sink();
    const err = await exportBooks(ctx, s).catch((e) => e);
    expect(err).toBeInstanceOf(ExportFailed);
    expect(err.message).toBe('The books keep changing; try again in a minute');
    expect(out.has('manifest.json')).toBe(false);
  });

  it('stops when aborted and writes no manifest', async () => {
    const { ctx } = fake({ rows: { customers: rowsFor(1) } });
    const { out, s } = sink();
    const controller = new AbortController();
    controller.abort();
    await expect(exportBooks(ctx, s, undefined, controller.signal)).rejects.toBeInstanceOf(ExportFailed);
    expect(out.has('manifest.json')).toBe(false);

    const later = new AbortController();
    const second = sink();
    await expect(exportBooks(ctx, second.s, (p) => p.stage === 'reading' && later.abort(), later.signal)).rejects.toBeInstanceOf(ExportFailed);
    expect(second.out.has('manifest.json')).toBe(false);
  });
});
