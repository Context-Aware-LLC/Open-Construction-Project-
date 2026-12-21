import { afterEach, describe, expect, it } from 'vitest';
import { appearanceForm, appearanceValue, businessForm, businessPatch, logoFromFile, Refusal, type Appearance, type BusinessEdit, type Company } from '../src/index.ts';

const co: Company = { company_id: 'c', name: 'Test Co', currency: 'USD', time_zone: 'America/Los_Angeles', level: 'money', connection_id: null };
const row = (over: Record<string, unknown> = {}) => ({
  id: 'c',
  name: 'Henderson Builders',
  currency: 'USD',
  time_zone: 'America/Los_Angeles',
  default_hourly_rate: 60,
  tax_label: 'Sales tax',
  tax_rate: 8.25,
  payment_terms_days: 30,
  invoice_notes: 'Thank you.',
  payment_methods: ['Check', 'Zelle'],
  phone: '555-0100',
  email: 'office@example.com',
  address: '12 Oak St',
  license_number: 'LIC-1',
  ...over,
});
const edit = (over: Partial<BusinessEdit> = {}, from = row()): BusinessEdit => ({ ...businessForm(from), ...over });

describe('the business form', () => {
  it('reads the company row as text', () => {
    expect(businessForm(row())).toEqual({
      name: 'Henderson Builders',
      phone: '555-0100',
      email: 'office@example.com',
      address: '12 Oak St',
      licenseNumber: 'LIC-1',
      defaultRate: '60.00',
      taxLabel: 'Sales tax',
      taxRate: '8.25',
      termsDays: '30',
      invoiceNotes: 'Thank you.',
      paymentMethods: ['Check', 'Zelle'],
    });
  });

  it('shows empty for what was never set', () => {
    expect(businessForm(row({ default_hourly_rate: null, tax_label: null, tax_rate: null, payment_terms_days: null, invoice_notes: null, phone: null, license_number: null }))).toMatchObject({
      defaultRate: '',
      taxLabel: '',
      taxRate: '',
      termsDays: '',
      invoiceNotes: '',
      phone: '',
      licenseNumber: '',
    });
  });
});

describe('businessPatch', () => {
  it('is empty when nothing changed', () => {
    expect(businessPatch(row(), edit(), co)).toEqual({});
  });

  it('is empty when the only difference is spaces around a value', () => {
    expect(businessPatch(row(), edit({ name: ' Henderson Builders ', paymentMethods: [' Check', 'Zelle '] }), co)).toEqual({});
  });

  it('writes only the changed columns, as numbers where the column is a number', () => {
    expect(businessPatch(row(), edit({ taxRate: '9.5', termsDays: '15', defaultRate: '72.50', phone: '555-0199' }), co)).toEqual({
      tax_rate: 9.5,
      payment_terms_days: 15,
      default_hourly_rate: 72.5,
      phone: '555-0199',
    });
  });

  it('turns blank optional fields into null', () => {
    expect(businessPatch(row(), edit({ taxLabel: ' ', taxRate: '', termsDays: '', defaultRate: '', invoiceNotes: '', address: '' }), co)).toEqual({
      tax_label: null,
      tax_rate: null,
      payment_terms_days: null,
      default_hourly_rate: null,
      invoice_notes: null,
      address: null,
    });
  });

  it('takes the new payment methods in order, dropping blank lines', () => {
    expect(businessPatch(row(), edit({ paymentMethods: ['Cash', ' ', 'Zelle'] }), co)).toEqual({ payment_methods: ['Cash', 'Zelle'] });
  });

  it('accepts a tax rate of 8.25, 0 and 100', () => {
    expect(businessPatch(row({ tax_rate: null }), edit({ taxRate: '8.25' }, row({ tax_rate: null })), co)).toEqual({ tax_rate: 8.25 });
    expect(businessPatch(row(), edit({ taxRate: '0' }), co)).toEqual({ tax_rate: 0 });
    expect(businessPatch(row(), edit({ taxRate: '100' }), co)).toEqual({ tax_rate: 100 });
  });

  const refused = (e: Partial<BusinessEdit>) => {
    try {
      businessPatch(row(), edit(e), co);
    } catch (err) {
      expect(err).toBeInstanceOf(Refusal);
      expect((err as Refusal).code).toBe('invalid');
      return;
    }
    throw new Error('was not refused');
  };

  it.each([['101'], ['-1'], ['abc'], ['8.12345']])('refuses a tax rate of %s', (taxRate) => refused({ taxRate }));
  it.each([['1.5'], ['400'], ['-2'], ['x']])('refuses payment terms of %s', (termsDays) => refused({ termsDays }));
  it('accepts payment terms of 30, 0 and 365', () => {
    expect(businessPatch(row({ payment_terms_days: null }), edit({ termsDays: '30' }, row({ payment_terms_days: null })), co)).toEqual({ payment_terms_days: 30 });
    expect(businessPatch(row(), edit({ termsDays: '0' }), co)).toEqual({ payment_terms_days: 0 });
    expect(businessPatch(row(), edit({ termsDays: '365' }), co)).toEqual({ payment_terms_days: 365 });
  });
  it('refuses more than 10 payment methods', () => refused({ paymentMethods: Array.from({ length: 11 }, (_, i) => `Method ${i}`) }));
  it('accepts exactly 10', () => {
    const ten = Array.from({ length: 10 }, (_, i) => `Method ${i}`);
    expect(businessPatch(row(), edit({ paymentMethods: ten }), co)).toEqual({ payment_methods: ten });
  });
  it('refuses a blank name', () => refused({ name: '  ' }));
  it('refuses a name past 200 characters', () => refused({ name: 'x'.repeat(201) }));
  it('refuses a tax label past 40 characters', () => refused({ taxLabel: 'x'.repeat(41) }));
  it('refuses invoice notes past 2000 characters', () => refused({ invoiceNotes: 'x'.repeat(2001) }));
  it('refuses a phone past 40, an email past 200, an address past 500, a licence past 100', () => {
    refused({ phone: 'x'.repeat(41) });
    refused({ email: 'x'.repeat(201) });
    refused({ address: 'x'.repeat(501) });
    refused({ licenseNumber: 'x'.repeat(101) });
  });
  it('refuses a negative rate', () => refused({ defaultRate: '-5' }));

  it('does not let an old odd value block another edit', () => {
    const odd = row({ tax_label: 'x'.repeat(60) });
    expect(businessPatch(odd, { ...businessForm(odd), phone: '555-0111' }, co)).toEqual({ phone: '555-0111' });
  });
});

const look = (over: Partial<Appearance> = {}): Appearance => ({
  logoDataUri: null,
  logoPlacement: 'left',
  accentColor: '#26211c',
  fontFamily: 'sans',
  documentTitle: 'INVOICE',
  showStatusBadge: true,
  ...over,
});
const LOGO = 'data:image/png;base64,iVBORw0KGgo=';

describe('the appearance form', () => {
  it('reads the stored branding, with defaults for what was never set', () => {
    expect(appearanceForm({})).toEqual(look());
    expect(appearanceForm({ branding: { logoDataUri: LOGO, logoPlacement: 'right', accentColor: '#AA0000', fontFamily: 'serif', documentTitle: 'Estimate', showStatusBadge: false } })).toEqual(
      look({ logoDataUri: LOGO, logoPlacement: 'right', accentColor: '#aa0000', fontFamily: 'serif', documentTitle: 'Estimate', showStatusBadge: false })
    );
  });
});

describe('appearanceValue', () => {
  it('replaces the edited keys and keeps every other one', () => {
    const stored = { branding: { logoDataUri: LOGO, extra: 1, nested: { a: [1, 2] } } };
    const value = appearanceValue(stored, look({ logoDataUri: LOGO, accentColor: '#AA0000', documentTitle: 'Estimate' }));
    expect(value).toEqual({ logoDataUri: LOGO, extra: 1, nested: { a: [1, 2] }, logoPlacement: 'left', accentColor: '#aa0000', fontFamily: 'sans', documentTitle: 'Estimate', showStatusBadge: true });
  });

  it('starts from nothing when no branding was stored', () => {
    expect(appearanceValue({}, look())).toEqual({ logoPlacement: 'left', accentColor: '#26211c', fontFamily: 'sans', documentTitle: 'INVOICE', showStatusBadge: true });
  });

  it('leaves the logo out when there is none', () => {
    expect(appearanceValue({ branding: { logoDataUri: LOGO } }, look())).not.toHaveProperty('logoDataUri');
  });

  it('does not change the stored object it was given', () => {
    const stored = { branding: { extra: 1 } };
    appearanceValue(stored, look({ accentColor: '#112233' }));
    expect(stored).toEqual({ branding: { extra: 1 } });
  });

  it.each([['red'], ['#12345'], ['#1234567'], ['26211c'], ['#gggggg']])('refuses an accent of %s', (accentColor) => {
    expect(() => appearanceValue({}, look({ accentColor }))).toThrow(Refusal);
  });

  it('refuses a document title past 24 characters, and takes exactly 24 or none', () => {
    expect(() => appearanceValue({}, look({ documentTitle: 'x'.repeat(25) }))).toThrow(Refusal);
    expect(appearanceValue({}, look({ documentTitle: 'x'.repeat(24) }))).toMatchObject({ documentTitle: 'x'.repeat(24) });
    expect(appearanceValue({}, look({ documentTitle: '' }))).toMatchObject({ documentTitle: '' });
  });

  it('refuses a logo the printer would not use', () => {
    expect(() => appearanceValue({}, look({ logoDataUri: 'data:image/gif;base64,AAAA' }))).toThrow(Refusal);
    expect(() => appearanceValue({}, look({ logoDataUri: `data:image/png;base64,${'A'.repeat(400_000)}` }))).toThrow(Refusal);
  });
});

describe('logoFromFile', () => {
  const g = globalThis as Record<string, unknown>;
  const saved = { createImageBitmap: g.createImageBitmap, document: g.document };
  afterEach(() => {
    g.createImageBitmap = saved.createImageBitmap;
    g.document = saved.document;
  });

  // A picture that is `width` by `height`; a canvas that encodes 4 characters a pixel.
  function canvasOf(width: number, height: number) {
    const sizes: [number, number][] = [];
    g.createImageBitmap = async () => ({ width, height, close() {} });
    g.document = {
      createElement: () => {
        const canvas = {
          width: 0,
          height: 0,
          getContext: () => ({ drawImage() {} }),
          toDataURL: (type: string) => {
            sizes.push([canvas.width, canvas.height]);
            return `data:${type};base64,${'A'.repeat(canvas.width * canvas.height * 4)}`;
          },
        };
        return canvas;
      },
    };
    return sizes;
  }

  it('refuses anything but PNG or JPEG', async () => {
    await expect(logoFromFile(new Blob(['x'], { type: 'image/gif' }))).rejects.toMatchObject({ code: 'invalid' });
    await expect(logoFromFile(new Blob(['x'], { type: 'text/plain' }))).rejects.toBeInstanceOf(Refusal);
  });

  it('keeps a small picture at its own size, in its own format', async () => {
    const sizes = canvasOf(100, 50);
    const uri = await logoFromFile(new Blob(['x'], { type: 'image/jpeg' }));
    expect(uri.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(sizes).toEqual([[100, 50]]);
  });

  it('scales a large picture down until it fits in 400,000 characters', async () => {
    const sizes = canvasOf(4000, 3000);
    const uri = await logoFromFile(new Blob(['x'], { type: 'image/png' }));
    expect(uri.length).toBeLessThanOrEqual(400_000);
    expect(uri.startsWith('data:image/png;base64,')).toBe(true);
    expect(sizes.length).toBeGreaterThan(1);
    // The shape stays the same.
    const [w, h] = sizes.at(-1)!;
    expect(Math.abs(w / h - 4 / 3)).toBeLessThan(0.02);
  });

  it('gives up with a reason when it cannot get small enough', async () => {
    g.createImageBitmap = async () => ({ width: 100, height: 100, close() {} });
    g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {} }), toDataURL: () => `data:image/png;base64,${'A'.repeat(500_000)}` }) };
    await expect(logoFromFile(new Blob(['x'], { type: 'image/png' }))).rejects.toMatchObject({ code: 'invalid' });
  });

  it('says so when the file is not a picture at all', async () => {
    g.createImageBitmap = async () => {
      throw new Error('bad image');
    };
    await expect(logoFromFile(new Blob(['x'], { type: 'image/png' }))).rejects.toMatchObject({ code: 'invalid' });
  });
});
