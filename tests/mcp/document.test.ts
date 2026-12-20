// The `document` function: draws an invoice or report as a PDF.
import { randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { API, connect, owner, publishable, rest, service, type Agent, type Owner } from './helpers.ts';

// A solid-colour PNG, built by hand so the test needs no image library.
function png(w: number, h: number, rgb: [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 255]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(body));
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

let o: Owner;
let a: Agent;
let invoiceId: string;

async function upload(path: string, body: Buffer, type: string) {
  const res = await fetch(`${API}/storage/v1/object/company-files/${path}`, {
    method: 'POST',
    headers: { apikey: publishable, Authorization: `Bearer ${o.token}`, 'Content-Type': type },
    body: new Uint8Array(body),
  });
  if (!res.ok) throw new Error(`upload ${path}: ${res.status} ${await res.text()}`);
}

function ask(token: string, body: Record<string, unknown>) {
  return fetch(`${API}/functions/v1/document`, {
    method: 'POST',
    headers: { apikey: publishable, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const pdfText = (b: Buffer) => b.subarray(0, 5).toString();
const settings = (id: string, value: unknown, key = 'branding') => service(`company_settings?company_id=eq.${id}&key=eq.${key}`, { value }, 'PATCH');

beforeAll(async () => {
  o = await owner('Fox & Sons Remodeling');
  a = await connect(o, 'money');
  const customer = (await a.call('create_customers', { customers: [{ name: 'Nguyen', address: '9 Elm Rd', email: 'n@example.test' }] })).customers[0];
  const job = (await a.call('create_jobs', { jobs: [{ name: 'Bathroom', customer_id: customer.id, address: '9 Elm Rd', hourly_rate: 70 }] })).jobs[0];
  await a.call('record_time', { entries: [{ job_id: job.id, start: '2026-12-02T08:00', end: '2026-12-02T11:30' }] });
  const draft = await a.call('create_invoice_draft', { job_id: job.id, notes: 'Thanks for the business!', show_payment_methods: true, extra_lines: [{ description: 'Trip charge', amount: 25 }] });
  invoiceId = draft.id;
  await rest(o.token, `companies?id=eq.${o.companyId}`, { payment_methods: ['Venmo @foxsons', 'Check to Fox & Sons, 12 Main St'] }, 'PATCH');
  await service('company_settings', [
    { company_id: o.companyId, key: 'branding', value: { logoDataUri: `data:image/png;base64,${png(120, 60, [200, 60, 30]).toString('base64')}`, accentColor: '#1d4ed8', fontFamily: 'serif', logoPlacement: 'left' } },
  ]);
});

describe('document function', () => {
  it('draws a draft invoice as a PDF', async () => {
    const res = await ask(o.token, { kind: 'invoice', id: invoiceId });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toMatch(/^inline; filename\*=UTF-8''/);
    expect(pdfText(Buffer.from(await res.arrayBuffer()))).toBe('%PDF-');
  });

  it('prints job photos, and leaves out what it can’t', async () => {
    const photos = [`${o.companyId}/photos/${randomUUID()}.png`, `${o.companyId}/photos/${randomUUID()}.png`, `${o.companyId}/photos/${randomUUID()}.png`];
    await upload(photos[0]!, png(1200, 1000, [30, 120, 90]), 'image/png');
    await upload(photos[1]!, png(1200, 1000, [90, 30, 120]), 'image/png');
    // The third was never uploaded.
    await rest(o.token, `invoices?id=eq.${invoiceId}`, { photo_paths: photos }, 'PATCH');
    const res = await ask(o.token, { kind: 'invoice', id: invoiceId });
    expect(res.status).toBe(200);
    await res.arrayBuffer();
    // One PNG too many for the page's budget, one missing.
    expect(res.headers.get('x-photos-left-out')).toBe('2');
    await rest(o.token, `invoices?id=eq.${invoiceId}`, { photo_paths: [] }, 'PATCH');
  });

  it('answers a stranger and a bad request the same way it answers a missing document', async () => {
    const other = await owner('Other Co');
    expect((await ask(other.token, { kind: 'invoice', id: invoiceId })).status).toBe(404);
    expect((await ask(o.token, { kind: 'invoice', id: randomUUID() })).status).toBe(404);
    expect((await ask(o.token, { kind: 'invoice', id: 'nope' })).status).toBe(400);
    expect((await ask(o.token, { kind: 'bill', id: invoiceId })).status).toBe(400);
    expect((await fetch(`${API}/functions/v1/document`, { method: 'POST', body: '{}' })).status).toBe(401);
  });

  it('keeps an issued invoice looking as it did, and hands out a one-hour link to the same file', async () => {
    await a.call('issue_document', { kind: 'invoice', id: invoiceId });
    const first = Buffer.from(await (await ask(o.token, { kind: 'invoice', id: invoiceId })).arrayBuffer());
    // The owner rebrands, and renames the business.
    await settings(o.companyId, { accentColor: '#16a34a', fontFamily: 'mono' });
    await rest(o.token, `companies?id=eq.${o.companyId}`, { name: 'Fox Construction' }, 'PATCH');
    const second = Buffer.from(await (await ask(o.token, { kind: 'invoice', id: invoiceId })).arrayBuffer());
    expect(second.equals(first)).toBe(true);

    const link = await (await ask(o.token, { kind: 'invoice', id: invoiceId, link: true })).json();
    expect(link.file_name).toMatch(/\.pdf$/);
    expect(new Date(link.expires_at).getTime() - Date.now()).toBeGreaterThan(55 * 60_000);
    const download = await fetch(`${API}${link.path}`);
    expect(download.status).toBe(200);
    expect(Buffer.from(await download.arrayBuffer()).equals(first)).toBe(true);
  });

  it('can’t be written to by the owner’s own session', async () => {
    const path = `${o.companyId}/documents/${invoiceId}/forged.pdf`;
    await expect(upload(path, Buffer.from('%PDF-forged'), 'application/pdf')).rejects.toThrow(/403|row-level|Unauthorized/i);
  });
});
