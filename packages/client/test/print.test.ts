import { describe, expect, it } from 'vitest';
import { lookFrom, paymentUrl, printable, printState, type Look } from '../src/index.ts';

const company = { currency: 'USD', time_zone: 'America/Los_Angeles', name: 'Fox & Sons', payment_methods: ['Venmo @foxsons', 'Check to Fox & Sons', 'Cash App $fox'] };
const job = { id: 'j1', name: 'Bathroom', address: '9 Elm Rd', document_language: null, customer: { name: 'Nguyen', address: '1 Main', language: 'en' } };
const look = (settings: Record<string, unknown> = {}, over: Partial<Look> = {}): Look => ({
  ...lookFrom({ kind: 'invoice', company, settings, person: { name: 'Sam Fox', email: 'sam@example.test' }, jobs: [job] }),
  ...over,
});
const doc = (over: Record<string, unknown> = {}) => ({
  id: 'd1',
  job_id: 'j1',
  status: 'sent',
  number: 12,
  subtotal: '525.00',
  tax_amount: '0',
  tax_label: null,
  tax_rate: null,
  total: '525.00',
  due_date: '2026-12-30',
  notes: 'Thanks',
  show_payment_methods: true,
  issued_at: '2026-12-20T18:00:00Z',
  created_at: '2026-12-19T18:00:00Z',
  photo_paths: [],
  ...over,
});
const lines = [
  { id: 'l1', type: 'punch', description: 'Labor', service_date: '2026-12-10T16:00:00Z', hours: '10.5', amount: '525.00', job_id: null },
  { id: 'l2', type: 'custom', description: 'Trip charge', service_date: null, hours: null, amount: '25.00', job_id: null },
];

describe('how to pay', () => {
  it.each([
    ['Venmo @foxsons', 'https://venmo.com/u/foxsons'],
    ['Cash App $fox', 'https://cash.app/$fox'],
    ['$fox', 'https://cash.app/$fox'],
    ['Pay at paypal.me/fox/50', 'https://paypal.me/fox/50'],
    ['See https://pay.example.com/abc.', 'https://pay.example.com/abc'],
    ['Check to Fox & Sons', null],
    ['Email me at fox@example.com', null],
    ['@foxsons', null],
  ])('%s', (line, url) => expect(paymentUrl(line)).toBe(url));
});

describe('the look', () => {
  it('falls back when settings are missing or wrong', () => {
    const l = look({ branding: { accentColor: 'red', fontFamily: 'comic', logoDataUri: 'javascript:alert(1)', logoPlacement: 'up', documentTitle: 5 } });
    expect(l).toMatchObject({ accent: '#26211c', font: 'sans', logo: null, logoPlacement: 'left', title: 'INVOICE', showStatus: true });
    expect(look({ branding: { documentTitle: '' } }).title).toBe('');
  });

  it('takes the owner’s choices, and the job’s language', () => {
    const l = lookFrom({ kind: 'invoice', company, settings: { branding: { accentColor: '#1D4ED8', fontFamily: 'serif' } }, person: {}, jobs: [{ ...job, document_language: 'es' }] });
    expect(l).toMatchObject({ accent: '#1d4ed8', font: 'serif', language: 'es', billTo: ['Nguyen', '9 Elm Rd'] });
  });

  it('puts the header lines in the order the owner picked, without empty ones', () => {
    const l = look({ company: { invoiceFields: ['phone', 'businessName', 'license', 'email'], city: 'Austin', state: 'TX' } });
    expect(l.from.map((b) => b.key)).toEqual(['businessName', 'email']);
    expect(l.from[1]!.lines).toEqual(['sam@example.test']);
  });
});

describe('the page', () => {
  it('prints an issued invoice with its totals, due date, payment lines and file name', () => {
    const p = printable('invoice', doc(), lines, look());
    expect(p).toMatchObject({ title: 'INVOICE', status: 'Sent', watermark: null, due: 'Due 12/30/2026', billTo: ['Nguyen', '9 Elm Rd'], notes: 'Thanks', fileName: 'Invoice - 012 - Nguyen.pdf' });
    expect(p.totals).toEqual([{ label: 'Total', value: '$525.00', grand: true }]);
    expect(p.sections[0]!.lines.map((l) => [l.description, l.hours, l.amount])).toEqual([
      ['Labor', '10.5 hr', '$525.00'],
      ['Trip charge', '', '$25.00'],
    ]);
    expect(p.pay.map((x) => [x.text, x.url, x.codeLabel])).toEqual([
      ['Venmo @foxsons', 'https://venmo.com/u/foxsons', 'Venmo'],
      ['Check to Fox & Sons', null, null],
      ['Cash App $fox', 'https://cash.app/$fox', 'Cash App'],
    ]);
  });

  it('a draft or void copy says what it is, whatever the badge setting', () => {
    const quiet = look({ branding: { showStatusBadge: false } });
    expect(printable('invoice', doc({ status: 'sent' }), lines, quiet)).toMatchObject({ status: null, watermark: null });
    expect(printable('invoice', doc({ status: 'draft', number: null }), lines, quiet)).toMatchObject({ status: 'Draft', watermark: 'DRAFT' });
    expect(printable('invoice', doc({ status: 'void' }), lines, quiet)).toMatchObject({ status: 'Void', watermark: 'VOID' });
  });

  it('is in Spanish when the job is, and a void report agrees in gender', () => {
    const es = { ...look(), language: 'es' as const };
    const inv = printable('invoice', doc({ status: 'void' }), lines, es);
    expect(inv).toMatchObject({ title: 'FACTURA', status: 'Anulada', billToLabel: 'Facturar a' });
    const rep = printable('report', { ...doc({ status: 'void', total_hours: '10.5' }), job_id: undefined }, lines.map((l) => ({ ...l, job_id: 'j1' })), es);
    expect(rep).toMatchObject({ title: 'REPORTE DE TRABAJO', status: 'Anulado' });
  });

  it('shows tax, and no payment lines unless asked', () => {
    const p = printable('invoice', doc({ tax_amount: '43.31', subtotal: '525.00', total: '568.31', tax_label: 'Sales tax', tax_rate: '8.25', show_payment_methods: false }), lines, look());
    expect(p.totals.map((t) => t.label)).toEqual(['Subtotal', 'Sales tax (8.25%)', 'Total']);
    expect(p.pay).toEqual([]);
  });

  it('a report groups by job and totals hours and expenses', () => {
    const rep = printable(
      'report',
      { ...doc({ total_hours: '12', subtotal: '700.00', total: '700.00' }), job_id: undefined },
      [
        { id: 'a', type: 'punch', description: 'Labor', service_date: '2026-12-10T16:00:00Z', hours: '10', amount: '500.00', job_id: 'j1' },
        { id: 'b', type: 'expense', description: 'Expense', service_date: '2026-12-10T18:00:00Z', hours: null, amount: '84.00', job_id: 'j1' },
        { id: 'c', type: 'punch', description: 'Labor', service_date: '2026-12-11T16:00:00Z', hours: '2', amount: '116.00', job_id: 'j2' },
      ],
      look({}, { jobs: { j1: { name: 'Bathroom', address: '9 Elm Rd' }, j2: { name: 'Fence', address: '' } } })
    );
    expect(rep.sections.map((s) => [s.heading, s.total])).toEqual([
      ['Bathroom', '$584.00'],
      ['Fence', '$116.00'],
    ]);
    expect(rep.totals.map((t) => [t.label, t.value])).toEqual([
      ['Total hours', '12 hr'],
      ['Expenses', '$84.00'],
      ['Subtotal', '$700.00'],
      ['Total', '$700.00'],
    ]);
    expect(rep.period).toContain('–');
  });

  it('keeps file names safe', () => {
    const p = printable('invoice', doc(), lines, look({}, { customer: 'A/B: "C"?', fileName: ['customerName'] }));
    expect(p.fileName).toBe('A B C.pdf');
  });
});

describe('when a stored PDF is still right', () => {
  it('changes with what shows, not with what doesn’t', () => {
    const base = printState(doc());
    expect(printState(doc({ delivered_at: '2026-12-21T00:00:00Z', updated_at: 'x' }))).toBe(base);
    expect(printState(doc({ status: 'paid' }))).not.toBe(base);
    expect(printState(doc({ notes: 'Changed' }))).not.toBe(base);
    expect(printState(doc({ photo_paths: ['a'] }))).not.toBe(base);
  });
});
