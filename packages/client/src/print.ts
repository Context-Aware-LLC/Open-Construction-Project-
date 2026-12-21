// What an invoice or work report says on paper, worked out as plain text and
// numbers. The `document` function draws it; nothing here knows about PDFs.
//
// It comes in two halves. The Look is everything about the business, the
// customer and the styling; it is frozen the first time an issued document is
// printed, so a logo or address changed later never alters an invoice the
// customer already has. The rest (status, due date, notes, what is shown) is
// read from the document each time.
//
// The wording and layout rules follow the phone app's invoice, which reads and
// writes the same settings.
import { formatInvoiceNumber, formatMoney, localDateKey, toDate } from '../../domain/src/index.ts';
import { all, must, Refusal, type Ctx, type Row } from './context.ts';
import type { Kind } from './drafts.ts';

export type DocLanguage = 'en' | 'es';

// ---------------------------------------------------------------------------
// Words

const ES: Record<string, string> = {
  INVOICE: 'FACTURA',
  'WORK REPORT': 'REPORTE DE TRABAJO',
  Draft: 'Borrador',
  Sent: 'Enviada',
  Paid: 'Pagada',
  Void: 'Anulada',
  'Void report': 'Anulado',
  'Bill to': 'Facturar a',
  'Due {date}': 'Vence el {date}',
  '{hours} hr': '{hours} h',
  Labor: 'Mano de obra',
  Expense: 'Gasto',
  Other: 'Otro',
  Subtotal: 'Subtotal',
  Tax: 'Impuesto',
  Total: 'Total',
  'Total hours': 'Total de horas',
  Expenses: 'Gastos',
  'Unknown job': 'Trabajo desconocido',
  'How to pay': 'Cómo pagar',
  Photos: 'Fotos',
  'Happy with the work? Leave us a Google review.': '¿Le gustó nuestro trabajo? Déjenos una reseña en Google.',
  'Scan the code with your phone camera, or tap here.': 'Escanee el código con la cámara de su teléfono o toque aquí.',
};

function word(lang: DocLanguage, english: string, vars: Record<string, string> = {}): string {
  const text = lang === 'es' ? (ES[english] ?? english) : english;
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => vars[name] ?? whole);
}

const LOCALES = { en: 'en-US', es: 'es-US' } as const;

function dateText(at: Date | null, lang: DocLanguage, timeZone: string, long = false): string {
  if (!at) return '';
  return new Intl.DateTimeFormat(LOCALES[lang], long ? { timeZone, month: 'long', day: 'numeric', year: 'numeric' } : { timeZone }).format(at);
}

// A due date is a calendar day, not a moment in any zone.
const dayText = (day: string, lang: DocLanguage) => dateText(new Date(`${day}T12:00:00Z`), lang, 'UTC');

// ---------------------------------------------------------------------------
// Settings the phone saves. Anything unrecognised falls back to a safe default.

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const oneLine = (v: unknown, max: number) => text(v).replace(/\s+/g, ' ').slice(0, max);

const DEFAULT_ACCENT = '#26211c';
const LOGO = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;
const MAX_LOGO = 400_000;

type Placement = 'left' | 'center' | 'right';
export type Font = 'sans' | 'serif' | 'mono';
const pick = <T extends string>(v: unknown, allowed: readonly T[]): T => (allowed.includes(v as T) ? (v as T) : allowed[0]!);

function branding(raw: Row) {
  const logo = typeof raw.logoDataUri === 'string' && raw.logoDataUri.length <= MAX_LOGO && LOGO.test(raw.logoDataUri) ? raw.logoDataUri : null;
  const accent = text(raw.accentColor).toLowerCase();
  return {
    logo,
    logoPlacement: pick<Placement>(raw.logoPlacement, ['left', 'center', 'right']),
    accent: /^#[0-9a-f]{6}$/.test(accent) ? accent : DEFAULT_ACCENT,
    font: pick<Font>(raw.fontFamily, ['sans', 'serif', 'mono']),
    // Never set is INVOICE; cleared on purpose is '' and prints none.
    title: typeof raw.documentTitle === 'string' ? oneLine(raw.documentTitle, 24) : 'INVOICE',
    showStatus: raw.showStatusBadge !== false,
  };
}

// What the reader above makes of the stored `branding` value.
export type Branding = ReturnType<typeof branding>;

// 5550142000 -> 555—014—2000, as the phone prints it; anything else as typed.
function phoneText(phone: unknown): string {
  const digits = text(phone).replace(/\D/g, '');
  return digits.length === 10 ? `${digits.slice(0, 3)}—${digits.slice(3, 6)}—${digits.slice(6)}` : text(phone);
}

// The header lines the owner picked, in their order, without the blank ones.
function headerLines(company: Row, extras: Row, person: Row): { key: string; lines: string[] }[] {
  const license = text(company.license_number);
  const cityLine = [text(extras.city), [text(extras.state), text(extras.zip)].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const blocks = new Map<string, string>([
    ['businessName', text(company.name)],
    ['ownerName', text(person.name)],
    ['address', [text(company.address), cityLine].filter(Boolean).join('\n')],
    ['phone', phoneText(company.phone)],
    ['email', text(company.email) || text(person.email)],
    ['license', license && `License #${license}`],
  ]);
  for (const f of Array.isArray(extras.customFields) ? extras.customFields : []) {
    if (text(f?.label) && text(f?.value)) blocks.set(`custom:${f.id}`, `${text(f.label)}: ${text(f.value)}`);
  }
  const chosen: unknown[] = Array.isArray(extras.invoiceFields) ? extras.invoiceFields : ['businessName', 'address', 'phone'];
  return chosen
    .map((k) => ({ key: String(k), lines: (blocks.get(String(k)) ?? '').split(/\n/).map((l) => l.trim()).filter(Boolean) }))
    .filter((b) => b.lines.length > 0);
}

const TRAILING = /[.,;:!?)\]]+$/;
const PLAIN = /^[\x21-\x7e]+$/;
// A domain with a path. No @, so an email address never reads as a link.
const BARE_LINK = /^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*$/i;

// Where a "how to pay" line can be paid, or null when it is only instructions.
export function paymentUrl(line: string): string | null {
  const words = line.split(/\s+/).map((w) => w.replace(TRAILING, '')).filter(Boolean);
  const full = words.find((w) => /^https?:\/\/\S+$/i.test(w));
  if (full) return full;
  const bare = words.find((w) => BARE_LINK.test(w));
  if (bare) return `https://${bare}`;
  // A handle is a link only when the line names the app.
  const cash = /cash\s?app/i.test(line) || words.length === 1 ? words.find((w) => /^\$[a-z][a-z0-9_-]{0,19}$/i.test(w)) : undefined;
  if (cash) return `https://cash.app/${cash}`;
  const venmo = /venmo/i.test(line) ? words.find((w) => /^@[a-z0-9_-]{2,30}$/i.test(w)) : undefined;
  return venmo ? `https://venmo.com/u/${venmo.slice(1)}` : null;
}

const APPS: Record<string, string> = { 'venmo.com': 'Venmo', 'paypal.me': 'PayPal', 'paypal.com': 'PayPal', 'cash.app': 'Cash App' };
function appName(url: string): string {
  const host = url.replace(/^https?:\/\//i, '').split(/[/?#]/)[0]!.toLowerCase().replace(/^www\./, '');
  return APPS[host] ?? host;
}

function reviewUrl(value: unknown): string | null {
  for (const raw of text(value).split(/\s+/).filter(Boolean)) {
    const w = raw.replace(TRAILING, '');
    if (w.length > 500 || !PLAIN.test(w)) continue;
    if (/^https?:\/\/[^/\s]+\.[^/\s]+/i.test(w)) return w;
    if (BARE_LINK.test(w)) return `https://${w}`;
    if (/^ChIJ[A-Za-z0-9_-]{10,}$/.test(w)) return `https://search.google.com/local/writereview?placeid=${w}`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// The look

export interface Look {
  currency: string;
  timeZone: string;
  language: DocLanguage;
  logo: string | null;
  logoPlacement: Placement;
  accent: string;
  font: Font;
  title: string;
  showStatus: boolean;
  businessName: string;
  from: { key: string; lines: string[] }[];
  // Who an invoice is for. Empty on a report.
  billTo: string[];
  customer: string;
  // The jobs a report covers, by id; an invoice's own job.
  jobs: Record<string, { name: string; address: string }>;
  payment: string[];
  review: { url: string; text: string | null } | null;
  fileName: string[];
}

export function lookFrom(input: {
  kind: Kind;
  company: Row;
  settings: Row;
  person: Row;
  jobs: Row[];
}): Look {
  const { company, settings, person, jobs } = input;
  const extras: Row = settings.company ?? {};
  const job = input.kind === 'invoice' ? jobs[0] : undefined;
  const languages = new Set(jobs.map((j) => j.document_language ?? j.customer?.language ?? 'en'));
  const customers = new Set(jobs.map((j) => text(j.customer?.name)));
  const url = reviewUrl(extras.reviewLink);
  return {
    ...branding(settings.branding ?? {}),
    currency: company.currency,
    timeZone: company.time_zone,
    // A report over customers who read different languages is in English.
    language: languages.size === 1 && languages.has('es') ? 'es' : 'en',
    businessName: text(company.name),
    from: headerLines(company, extras, person),
    billTo: job ? [text(job.customer?.name), extras.invoiceShowJobName === true ? text(job.name) : '', text(job.address) || text(job.customer?.address)].filter(Boolean) : [],
    customer: customers.size === 1 ? [...customers][0]! : '',
    jobs: Object.fromEntries(jobs.map((j) => [j.id, { name: text(j.name), address: text(j.address) }])),
    payment: (company.payment_methods ?? []).map((m: unknown) => text(m).slice(0, 200)).filter(Boolean).slice(0, 6),
    review: url ? { url, text: oneLine(extras.reviewText, 120) || null } : null,
    fileName: Array.isArray(extras.invoiceFilename) ? extras.invoiceFilename.map(String) : [],
  };
}

export async function loadLook(ctx: Ctx, kind: Kind, doc: Row, lines: Row[]): Promise<Look> {
  const cid = ctx.company.company_id;
  const jobIds: string[] = kind === 'invoice' ? [doc.job_id] : [...new Set(lines.map((l) => l.job_id as string))];
  const chunks = Array.from({ length: Math.ceil(jobIds.length / 100) }, (_, i) => jobIds.slice(i * 100, (i + 1) * 100));
  const [company, rows, owners, jobs] = await Promise.all([
    must<Row>(ctx.db.from('companies').select('*').eq('id', cid).single()),
    all((from, to) => ctx.db.from('company_settings').select('key, value').eq('company_id', cid).order('key').range(from, to)),
    must<Row[]>(ctx.db.from('memberships').select('user_id, display_name').eq('company_id', cid).eq('role', 'owner').order('created_at').limit(1)),
    Promise.all(chunks.map((ids) => must<Row[]>(ctx.db.from('jobs').select('id, name, address, document_language, customer:customers(name, address, language)').in('id', ids)))).then((r) => r.flat()),
  ]);
  const settings: Row = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const me: Row = settings[`employee/${owners[0]?.user_id}`] ?? {};
  const name = [text(me.firstName), text(me.lastName)].filter(Boolean).join(' ') || text(owners[0]?.display_name);
  return lookFrom({ kind, company, settings, person: { name, email: me.email }, jobs });
}

// ---------------------------------------------------------------------------
// The page

export interface PrintLine {
  description: string;
  date: string;
  hours: string;
  amount: string;
  // Labor, Expense or Other; reports only.
  type: string;
}

export interface Printable {
  language: DocLanguage;
  accent: string;
  font: Font;
  logo: string | null;
  logoPlacement: Placement;
  title: string;
  // Under a report's title: the days it covers.
  period: string;
  status: string | null;
  // Across every page of a draft or a voided document.
  watermark: string | null;
  due: string;
  businessName: string;
  from: string[];
  billToLabel: string;
  billTo: string[];
  // One with no heading on an invoice; one per job on a report.
  sections: { heading: string; caption: string; total: string; lines: PrintLine[] }[];
  totals: { label: string; value: string; grand: boolean }[];
  payLabel: string;
  pay: { text: string; url: string | null; codeLabel: string | null }[];
  review: { text: string; hint: string; url: string } | null;
  notes: string;
  photosLabel: string;
  footer: { number: string; date: string };
  fileName: string;
}

const MAX_CODES = 3;

// Dated lines by day, so a day's expense sits beside its work; the rest keep
// their order at the end.
function presentLines(lines: Row[], look: Look): (PrintLine & { row: Row; day: string | null })[] {
  const { language: lang, currency, timeZone } = look;
  return lines
    .map((row, index) => {
      // Invoices from before lines carried a date spell it in the text.
      const old = row.type === 'punch' && !row.service_date ? /^Labor\s+[—-]\s+(.+)$/.exec(row.description)?.[1]?.trim() : undefined;
      const said = old ? 'Labor' : String(row.description);
      const at = toDate(row.service_date);
      return {
        row,
        index,
        day: at ? localDateKey(at, timeZone) : null,
        description: said === 'Labor' || said === 'Expense' ? word(lang, said) : said,
        date: old ?? dateText(at, lang, timeZone),
        hours: row.hours == null ? '' : word(lang, '{hours} hr', { hours: String(Number(row.hours)) }),
        amount: formatMoney(Number(row.amount), currency),
        type: word(lang, row.type === 'punch' ? 'Labor' : row.type === 'expense' ? 'Expense' : 'Other'),
      };
    })
    .sort((a, b) => (a.day === b.day ? a.index - b.index : a.day == null ? 1 : b.day == null ? -1 : a.day < b.day ? -1 : 1));
}

const STATUS: Record<string, string> = { draft: 'Draft', sent: 'Sent', issued: 'Sent', paid: 'Paid', void: 'Void' };

// A name every file system takes.
const safeName = (v: string) => v.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '').slice(0, 80).trim();

export function printable(kind: Kind, doc: Row, lines: Row[], look: Look): Printable {
  const { language: lang, currency, timeZone } = look;
  const invoice = kind === 'invoice';
  const money = (n: unknown) => formatMoney(Number(n ?? 0), currency);
  const shown = presentLines(lines, look);
  const title = invoice ? (look.title === 'INVOICE' ? word(lang, 'INVOICE') : look.title) : word(lang, 'WORK REPORT');
  const unfinished = doc.status === 'draft' || doc.status === 'void';
  const statusWord = !invoice && doc.status === 'void' && lang === 'es' ? word(lang, 'Void report') : word(lang, STATUS[doc.status] ?? 'Draft');

  const days = shown.map((l) => l.day).filter((d) => d != null);
  const first = days[0] ?? localDateKey(doc.period_start, timeZone);
  const last = days.at(-1) ?? localDateKey(doc.period_end, timeZone);
  const longDay = (d: string) => dateText(new Date(`${d}T12:00:00Z`), lang, 'UTC', true);
  const period = invoice || !first || !last ? '' : first === last ? longDay(first) : `${longDay(first)} – ${longDay(last)}`;

  const jobIds = [...new Set(lines.map((l) => l.job_id as string))];
  const sum = (rows: { row: Row }[]) => rows.reduce((s, l) => s + Number(l.row.amount), 0);
  const sections = invoice
    ? [{ heading: '', caption: '', total: '', lines: shown }]
    : jobIds.map((id) => {
        const mine = shown.filter((l) => l.row.job_id === id);
        return { heading: look.jobs[id]?.name || word(lang, 'Unknown job'), caption: look.jobs[id]?.address ?? '', total: money(sum(mine)), lines: mine };
      });

  const taxed = Number(doc.tax_amount) > 0;
  const taxName = !doc.tax_label || doc.tax_label === 'Tax' ? word(lang, 'Tax') : doc.tax_label;
  const total = (label: string, value: string, grand = false) => ({ label, value, grand });
  const totals = [
    ...(invoice
      ? []
      : [
          total(word(lang, 'Total hours'), word(lang, '{hours} hr', { hours: String(Number(doc.total_hours)) })),
          total(word(lang, 'Expenses'), money(sum(shown.filter((l) => l.row.type === 'expense')))),
        ]),
    ...(taxed || !invoice ? [total(word(lang, 'Subtotal'), money(doc.subtotal))] : []),
    ...(taxed ? [total(`${taxName}${doc.tax_rate != null ? ` (${Number(doc.tax_rate)}%)` : ''}`, money(doc.tax_amount))] : []),
    total(word(lang, 'Total'), money(doc.total), true),
  ];

  let codes = 0;
  const pay = (invoice && doc.show_payment_methods ? look.payment : []).map((line) => {
    const url = paymentUrl(line);
    const coded = url != null && PLAIN.test(url) && codes++ < MAX_CODES;
    return { text: line, url, codeLabel: coded ? appName(url) : null };
  });

  const at = toDate(doc.issued_at) ?? toDate(doc.created_at);
  const number = invoice ? formatInvoiceNumber(doc.number) : '';
  const label = title || word(lang, 'INVOICE');
  const parts: Record<string, string> = {
    documentTitle: label.charAt(0) + label.slice(1).toLowerCase(),
    number,
    customerName: look.customer,
    jobName: invoice ? (look.jobs[doc.job_id]?.name ?? '') : '',
    businessName: look.businessName,
    date: localDateKey(at, timeZone) ?? '',
  };
  const blocks = invoice && look.fileName.some((b) => b in parts) ? look.fileName : invoice ? ['documentTitle', 'number', 'customerName'] : ['documentTitle', 'customerName'];
  const name = [...new Set(blocks)].map((b) => safeName(parts[b] ?? '')).filter(Boolean);
  if (!invoice && first && last) name.push(first === last ? first : `${first} to ${last}`);

  return {
    language: lang,
    accent: look.accent,
    font: look.font,
    logo: look.logo,
    logoPlacement: look.logoPlacement,
    title,
    period,
    // Whatever the badge setting, a draft or a voided copy says what it is.
    status: unfinished || (invoice && look.showStatus) ? statusWord : null,
    watermark: unfinished ? statusWord.toUpperCase() : null,
    due: invoice && doc.due_date ? word(lang, 'Due {date}', { date: dayText(doc.due_date, lang) }) : '',
    businessName: look.from.some((b) => b.key === 'businessName') ? look.businessName : '',
    from: look.from.filter((b) => b.key !== 'businessName').flatMap((b) => b.lines),
    billToLabel: word(lang, 'Bill to'),
    billTo: look.billTo,
    sections: sections.map((s) => ({ ...s, lines: s.lines.map(({ description, date, hours, amount, type }) => ({ description, date, hours, amount, type })) })),
    totals,
    payLabel: word(lang, 'How to pay'),
    pay,
    review: invoice && look.review ? { url: look.review.url, text: look.review.text ?? word(lang, 'Happy with the work? Leave us a Google review.'), hint: word(lang, 'Scan the code with your phone camera, or tap here.') } : null,
    notes: text(doc.notes),
    photosLabel: word(lang, 'Photos'),
    footer: { number: number && `#${number}`, date: dateText(at, lang, timeZone) },
    fileName: `${name.join(' - ') || 'Invoice'}.pdf`,
  };
}

// What can still change on an issued document and shows on the page. A stored
// PDF is reused while this stays the same.
export function printState(doc: Row): string {
  return JSON.stringify([doc.status, doc.due_date ?? null, doc.notes ?? null, !!doc.show_payment_methods, doc.photo_paths ?? []]);
}

// ---------------------------------------------------------------------------
// Asking the `document` function for a PDF

export interface Pdf {
  blob: Blob;
  fileName: string;
  // Photos chosen for it that are gone or in a format that can't be printed.
  photosLeftOut: number;
}

async function ask(ctx: Ctx, body: Record<string, unknown>): Promise<{ data: any; response?: Response }> {
  const { data, error, response } = await ctx.db.functions.invoke('document', { body });
  if (!error) return { data, response };
  const reply: Response | undefined = error.context instanceof Response ? error.context : undefined;
  const said = await reply?.json().catch(() => null);
  if (said?.error && said.message) throw new Refusal(said.error, said.message, said.hint);
  if (reply?.status === 404) {
    throw new Refusal('needs_update', 'This server can’t make PDFs yet.', 'Ask your agent to run the Open Construction installer again.');
  }
  throw new Refusal('document_failed', reply ? `The PDF couldn’t be made (${reply.status}).` : 'Failed to fetch the PDF.', 'Try again in a moment.');
}

export async function documentPdf(ctx: Ctx, kind: Kind, id: string): Promise<Pdf> {
  const { data, response } = await ask(ctx, { kind, id });
  const name = /filename\*=UTF-8''([^;]+)/.exec(response?.headers.get('content-disposition') ?? '')?.[1];
  return { blob: data, fileName: name ? decodeURIComponent(name) : `${kind}.pdf`, photosLeftOut: Number(response?.headers.get('x-photos-left-out') ?? 0) };
}

export interface PdfLink {
  // From the server's own root, so the caller can put its public address first.
  path: string;
  file_name: string;
  expires_at: string;
  photos_left_out: number;
}

export async function documentLink(ctx: Ctx, kind: Kind, id: string): Promise<PdfLink> {
  return (await ask(ctx, { kind, id, link: true })).data;
}
