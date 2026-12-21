import { ExportFailed } from '@open-construction/client';
import type { ExportSink } from '@open-construction/client';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { unzipSync, strFromU8 } from 'fflate';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ exportBooks: vi.fn() }));
vi.mock('@open-construction/client', async (original) => ({ ...(await original<object>()), ...db }));

const company = { company_id: 'c1', name: 'Henderson Builders', currency: 'USD', time_zone: 'America/Los_Angeles', level: 'money' as const, connection_id: null };
const ctx = { db: {} as never, company, userId: 'u1', now: new Date('2026-12-21T03:00:00Z') };
vi.mock('../src/session.tsx', () => ({ useCtx: () => () => ctx, useSession: () => ({ company }) }));

const { ExportSection } = await import('../src/settings/Export.tsx');
const { zipSink, bundleFolder } = await import('../src/settings/zip.ts');

const bytes = (s: string) => new TextEncoder().encode(s);
let created: Blob[] = [];
let revoked: string[] = [];

beforeEach(() => {
  db.exportBooks.mockReset();
  created = [];
  revoked = [];
  URL.createObjectURL = vi.fn((b: Blob | MediaSource) => {
    created.push(b as Blob);
    return `blob:desk/${created.length}`;
  });
  URL.revokeObjectURL = vi.fn((u: string) => void revoked.push(u));
});
afterEach(() => cleanup());

it('says what the bundle holds and what it leaves out', () => {
  render(<ExportSection />);
  const text = document.body.textContent!;
  expect(text).toMatch(/records and files/);
  expect(text).toMatch(/isn’t encrypted/);
  expect(text).toMatch(/Issued PDFs aren’t included/);
  expect(text).toMatch(/drawn again/);
});

it('shows progress by stage, then a Download link to a blob', async () => {
  db.exportBooks.mockImplementation(async (_c, sink: ExportSink, onProgress) => {
    onProgress({ stage: 'reading', done: 3, total: 10 });
    await sink.add('manifest.json', bytes('{}'));
    onProgress({ stage: 'files', done: 1, total: 2 });
    onProgress({ stage: 'finishing', done: 1, total: 1 });
  });
  const user = userEvent.setup();
  render(<ExportSection />);
  await user.click(screen.getByRole('button', { name: 'Export' }));
  const link = (await screen.findByRole('link', { name: /Download/ })) as HTMLAnchorElement;
  expect(link.getAttribute('href')).toBe('blob:desk/1');
  expect(link.getAttribute('download')).toBe('Henderson Builders-export-2026-12-20.zip');
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
});

it('names the stage while running, and a second press does nothing', async () => {
  let release!: () => void;
  db.exportBooks.mockImplementation(
    (_c, _s, onProgress) =>
      new Promise<void>((resolve) => {
        onProgress({ stage: 'files', done: 1, total: 4 });
        release = resolve;
      })
  );
  const user = userEvent.setup();
  render(<ExportSection />);
  await user.click(screen.getByRole('button', { name: 'Export' }));
  expect((await screen.findByRole('status')).textContent).toBe('Downloading receipts and photos (1 of 4)');
  expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
  expect(db.exportBooks).toHaveBeenCalledTimes(1);
  release();
  await screen.findByRole('link', { name: /Download/ });
});

it('Cancel aborts and shows no link', async () => {
  let signal!: AbortSignal;
  db.exportBooks.mockImplementation(
    (_c, _s, _p, s: AbortSignal) =>
      new Promise<void>((resolve) => {
        signal = s;
        s.addEventListener('abort', () => resolve());
      })
  );
  const user = userEvent.setup();
  render(<ExportSection />);
  await user.click(screen.getByRole('button', { name: 'Export' }));
  await user.click(await screen.findByRole('button', { name: 'Cancel' }));
  expect(signal.aborted).toBe(true);
  await screen.findByRole('button', { name: 'Export' });
  expect(screen.queryByRole('link')).toBeNull();
  expect(created.length).toBe(0);
});

it('a failure shows its message and Try again, and no link', async () => {
  db.exportBooks.mockRejectedValueOnce(new ExportFailed('A file the books mention is missing from storage: c1/r.jpg', 'Restore it.'));
  const user = userEvent.setup();
  render(<ExportSection />);
  await user.click(screen.getByRole('button', { name: 'Export' }));
  expect((await screen.findByRole('alert')).textContent).toMatch('missing from storage: c1/r.jpg');
  expect(screen.queryByRole('link')).toBeNull();
  expect(created.length).toBe(0);
  db.exportBooks.mockResolvedValueOnce({});
  await user.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByRole('link', { name: /Download/ });
  expect(screen.queryByRole('alert')).toBeNull();
});

it('revokes the blob URL when the page goes away', async () => {
  db.exportBooks.mockResolvedValue({});
  const user = userEvent.setup();
  const view = render(<ExportSection />);
  await user.click(screen.getByRole('button', { name: 'Export' }));
  await screen.findByRole('link', { name: /Download/ });
  view.unmount();
  await waitFor(() => expect(revoked).toEqual(['blob:desk/1']));
});

it('zips a book to the exact data, files and manifest entries', async () => {
  const { sink, finish } = zipSink('Acme-export-2026-12-20');
  await sink.add('data/customers.jsonl', bytes('{"id":"a"}\n'));
  await sink.add('files/c1/receipt.jpg', new Uint8Array([0xff, 0xd8, 1, 2, 3]));
  await sink.add('manifest.json', bytes('{"format":"x"}\n'));
  const blob = await finish();
  const out = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  expect(Object.keys(out).sort()).toEqual(['Acme-export-2026-12-20/data/customers.jsonl', 'Acme-export-2026-12-20/files/c1/receipt.jpg', 'Acme-export-2026-12-20/manifest.json']);
  expect(strFromU8(out['Acme-export-2026-12-20/data/customers.jsonl']!)).toBe('{"id":"a"}\n');
  expect([...out['Acme-export-2026-12-20/files/c1/receipt.jpg']!]).toEqual([0xff, 0xd8, 1, 2, 3]);
  expect(strFromU8(out['Acme-export-2026-12-20/manifest.json']!)).toBe('{"format":"x"}\n');
});

it('keeps compressed formats stored and deflates the rest', async () => {
  const { sink, finish } = zipSink();
  const big = bytes('abc'.repeat(2000));
  await sink.add('data/a.jsonl', big);
  await sink.add('files/x.png', big);
  const raw = new Uint8Array(await (await finish()).arrayBuffer());
  const view = new DataView(raw.buffer);
  const methods: Record<string, number> = {};
  for (let i = 0; i + 30 < raw.length; i++) {
    if (view.getUint32(i, true) === 0x04034b50) {
      const nameLen = view.getUint16(i + 26, true);
      methods[strFromU8(raw.subarray(i + 30, i + 30 + nameLen))] = view.getUint16(i + 8, true);
    }
  }
  expect(methods['files/x.png']).toBe(0);
  expect(methods['data/a.jsonl']).toBe(8);
});

it('makes the folder name safe', () => {
  expect(bundleFolder('a/b:c*"d', '2026-12-20')).toBe('abcd-export-2026-12-20');
  expect(bundleFolder('///', '2026-12-20')).toBe('business-export-2026-12-20');
});

it('a cancelled run settling late leaves the new run alone', async () => {
  const runs: { progress: (p: unknown) => void; resolve: () => void }[] = [];
  db.exportBooks.mockImplementation(
    (_c, _s, onProgress) =>
      new Promise<void>((resolve) => {
        runs.push({ progress: onProgress, resolve });
        onProgress({ stage: 'reading', done: 1, total: 10 });
      })
  );
  const user = userEvent.setup();
  render(<ExportSection />);
  await user.click(screen.getByRole('button', { name: 'Export' }));
  await user.click(await screen.findByRole('button', { name: 'Cancel' }));
  await user.click(screen.getByRole('button', { name: 'Export' }));
  runs[1]!.progress({ stage: 'files', done: 2, total: 5 });
  await screen.findByText('Downloading receipts and photos (2 of 5)');
  runs[0]!.progress({ stage: 'finishing', done: 1, total: 1 });
  runs[0]!.resolve();
  await new Promise((r) => setTimeout(r, 20));
  expect(screen.getByRole('status').textContent).toBe('Downloading receipts and photos (2 of 5)');
  expect(screen.queryByRole('link')).toBeNull();
  expect(created.length).toBe(0);
  runs[1]!.resolve();
  const link = await screen.findByRole('link', { name: /Download/ });
  expect(link.getAttribute('href')).toBe('blob:desk/1');
  expect(document.activeElement).toBe(link);
});
