// The business's own settings: who it is, what it charges, how invoices look.
// Company details are columns; the look is one `branding` value among the
// phone's other settings, so saving it keeps whatever else is stored there.
import { parseAmount, toAmountInput } from '../../domain/src/index.ts';
import { all, must, Refusal, type Company, type Ctx, type Row } from './context.ts';
import { lookFrom } from './print.ts';

export interface BusinessEdit {
  name: string;
  phone: string;
  email: string;
  address: string;
  licenseNumber: string;
  // As typed, in the company's number format.
  defaultRate: string;
  taxLabel: string;
  taxRate: string;
  termsDays: string;
  invoiceNotes: string;
  paymentMethods: string[];
}

export interface Appearance {
  logoDataUri: string | null;
  logoPlacement: 'left' | 'center' | 'right';
  accentColor: string;
  fontFamily: 'sans' | 'serif' | 'mono';
  documentTitle: string;
  showStatusBadge: boolean;
}

// What the company's table allows (20261209000001_core_tables.sql), and what
// the printer reads back (print.ts).
const MAX = { name: 200, phone: 40, email: 200, address: 500, licenseNumber: 100, taxLabel: 40, invoiceNotes: 2000, methods: 10, terms: 365, title: 24, logo: 400_000 } as const;
const LOGO = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;
const ACCENT = /^#[0-9a-fA-F]{6}$/;

const trimmed = (v: string) => v.trim();
const blank = (v: string) => v.trim() || null;
const methodsOf = (v: string[]) => v.map(trimmed).filter(Boolean);
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

// The company row, and every stored setting by key.
export async function loadSettings(ctx: Ctx): Promise<{ business: Row; values: Record<string, unknown> }> {
  const cid = ctx.company.company_id;
  const [business, rows] = await Promise.all([
    must<Row>(ctx.db.from('companies').select('*').eq('id', cid).single()),
    all((from, to) => ctx.db.from('company_settings').select('key, value').eq('company_id', cid).order('key').range(from, to)),
  ]);
  return { business, values: Object.fromEntries(rows.map((r) => [r.key as string, r.value])) };
}

export function businessForm(company: Row): BusinessEdit {
  const num = (v: unknown) => (v == null ? '' : String(Number(v)));
  return {
    name: company.name ?? '',
    phone: company.phone ?? '',
    email: company.email ?? '',
    address: company.address ?? '',
    licenseNumber: company.license_number ?? '',
    defaultRate: company.default_hourly_rate == null ? '' : toAmountInput(Number(company.default_hourly_rate), company.currency, { fixed: true }),
    taxLabel: company.tax_label ?? '',
    taxRate: num(company.tax_rate),
    termsDays: num(company.payment_terms_days),
    invoiceNotes: company.invoice_notes ?? '',
    paymentMethods: Array.isArray(company.payment_methods) ? [...company.payment_methods] : [],
  };
}

const invalid = (message: string, hint?: string) => new Refusal('invalid', message, hint);

// Only the columns that changed. A value is checked only when it changed, so
// an old odd value never blocks another edit; a blank optional one becomes null.
export function businessPatch(company: Row, edit: BusinessEdit, c: Company): Row {
  const was = businessForm(company);
  const set: Row = {};
  const text = (key: 'name' | 'phone' | 'email' | 'address' | 'licenseNumber' | 'taxLabel' | 'invoiceNotes', column: string, label: string, required = false) => {
    const v = trimmed(edit[key]);
    if (v === trimmed(was[key])) return;
    if (required && !v) throw invalid(`${label} can’t be empty.`);
    if (v.length > MAX[key]) throw invalid(`${label} can be at most ${MAX[key]} characters.`, `It is ${v.length}.`);
    set[column] = v || null;
  };
  text('name', 'name', 'The business name', true);
  text('phone', 'phone', 'The phone number');
  text('email', 'email', 'The email address');
  text('address', 'address', 'The address');
  text('licenseNumber', 'license_number', 'The license number');
  text('taxLabel', 'tax_label', 'The tax label');
  text('invoiceNotes', 'invoice_notes', 'The invoice notes');

  if (trimmed(edit.defaultRate) !== trimmed(was.defaultRate)) {
    const v = blank(edit.defaultRate);
    const n = v == null ? null : parseAmount(v, c.currency);
    if (v != null && (n == null || n >= 1e10)) throw invalid(`“${edit.defaultRate}” isn’t an hourly rate.`, 'Use a number like 45.50, not negative.');
    set.default_hourly_rate = n;
  }
  if (trimmed(edit.taxRate) !== trimmed(was.taxRate)) {
    const v = blank(edit.taxRate);
    const n = v == null ? null : parseAmount(v, c.currency, { maxDecimals: 4 });
    if (v != null && (n == null || n > 100)) throw invalid(`“${edit.taxRate}” isn’t a tax rate.`, 'Use a percentage from 0 to 100, with up to four decimals, like 8.25.');
    set.tax_rate = n;
  }
  if (trimmed(edit.termsDays) !== trimmed(was.termsDays)) {
    const v = blank(edit.termsDays);
    const n = v == null ? null : /^\d{1,3}$/.test(v) ? Number(v) : NaN;
    if (v != null && !(n! <= MAX.terms)) throw invalid(`“${edit.termsDays}” isn’t a number of days.`, `Use a whole number from 0 to ${MAX.terms}.`);
    set.payment_terms_days = n;
  }
  const methods = methodsOf(edit.paymentMethods);
  if (!same(methods, methodsOf(was.paymentMethods))) {
    if (methods.length > MAX.methods) throw invalid(`Payment methods are limited to ${MAX.methods}.`, `There are ${methods.length}.`);
    set.payment_methods = methods;
  }
  return set;
}

export function appearanceForm(values: Record<string, unknown>): Appearance {
  // The printer's own reader, so the form shows what an invoice would print.
  const look = lookFrom({ kind: 'invoice', company: {}, settings: { branding: values.branding }, person: {}, jobs: [] });
  return { logoDataUri: look.logo, logoPlacement: look.logoPlacement, accentColor: look.accent, fontFamily: look.font, documentTitle: look.title, showStatusBadge: look.showStatus };
}

// The stored `branding` object with the edited keys replaced and every other
// key left as it was, including ones only the phone knows.
export function appearanceValue(values: Record<string, unknown>, edit: Appearance): Record<string, unknown> {
  const accent = edit.accentColor.trim();
  if (!ACCENT.test(accent)) throw invalid(`“${edit.accentColor}” isn’t a color.`, 'Use six hex digits like #26211c.');
  const title = edit.documentTitle.trim();
  if (title.length > MAX.title) throw invalid(`The document title can be at most ${MAX.title} characters.`, `It is ${title.length}.`);
  if (edit.logoDataUri != null && (edit.logoDataUri.length > MAX.logo || !LOGO.test(edit.logoDataUri))) {
    throw invalid('That logo can’t be printed.', 'Use a PNG or JPEG of at most 400,000 characters as text.');
  }
  const stored = values.branding;
  const { logoDataUri: _old, ...rest } = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, unknown>) : {};
  return {
    ...rest,
    ...(edit.logoDataUri == null ? {} : { logoDataUri: edit.logoDataUri }),
    logoPlacement: edit.logoPlacement,
    accentColor: accent.toLowerCase(),
    fontFamily: edit.fontFamily,
    documentTitle: title,
    showStatusBadge: edit.showStatusBadge,
  };
}

// Nothing is written for an empty patch. A refused update changes no rows
// rather than failing, so none changed means the database said no.
export async function saveBusiness(ctx: Ctx, patch: Row): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  const done = await must<Row[]>(ctx.db.from('companies').update(patch).eq('id', ctx.company.company_id).select('id'));
  if (done.length === 0) throw new Refusal('permission_level', 'This connection’s level doesn’t allow that change.', 'Changing company details needs the owner or an agent at “Run the money”.');
}

export async function saveAppearance(ctx: Ctx, value: Record<string, unknown>): Promise<void> {
  await must(ctx.db.rpc('put_settings', { p_company: ctx.company.company_id, p_values: { branding: value } }));
}

// A picture chosen on the desk, as a PNG or JPEG data URI the printer will
// use: drawn on a canvas and made smaller until it fits.
export async function logoFromFile(file: Blob): Promise<string> {
  const type = file.type === 'image/png' || file.type === 'image/jpeg' ? file.type : null;
  if (!type) throw invalid('A logo has to be a PNG or JPEG picture.', file.type ? `This one is ${file.type}.` : undefined);
  let picture: { width: number; height: number; close?: () => void };
  try {
    picture = await createImageBitmap(file);
  } catch {
    throw invalid('That file couldn’t be read as a picture.', 'Choose a PNG or JPEG.');
  }
  try {
    const canvas = document.createElement('canvas');
    const draw = canvas.getContext('2d');
    if (!draw) throw invalid('This browser can’t resize pictures.');
    // Start at a size a printed header never needs more than.
    let scale = Math.min(1, 800 / Math.max(picture.width, picture.height));
    for (;;) {
      canvas.width = Math.max(1, Math.round(picture.width * scale));
      canvas.height = Math.max(1, Math.round(picture.height * scale));
      draw.drawImage(picture as CanvasImageSource, 0, 0, canvas.width, canvas.height);
      const uri = canvas.toDataURL(type, 0.85);
      if (uri.length <= MAX.logo && LOGO.test(uri)) return uri;
      if (canvas.width <= 16 || canvas.height <= 16) throw invalid('That picture can’t be made small enough for an invoice.', 'Try a simpler one.');
      // Characters grow with area, so the side shrinks with the square root.
      scale *= Math.min(0.9, Math.sqrt(MAX.logo / uri.length));
    }
  } finally {
    picture.close?.();
  }
}
