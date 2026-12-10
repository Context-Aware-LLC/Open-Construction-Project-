// Money: reading an amount someone typed, rounding, and printing it.
//
// Every amount is in the company's currency (unset = US dollars), in that
// currency's number format whatever the reader's language: Peru writes
// 1,250.50, Spain 1250,50 and Paraguay 1.250 with no decimals at all. Amounts
// are stored as plain numbers, so picking a currency converts nothing; it
// changes the symbol, the separators and the rounding.
//
// Unlike the phone app's original module, nothing here holds a "current"
// currency: a server answers for many companies at once, so every function
// takes the currency it works in.

export type CurrencyCode =
  | 'USD'
  | 'ARS'
  | 'BOB'
  | 'CLP'
  | 'COP'
  | 'CRC'
  | 'EUR'
  | 'GTQ'
  | 'HNL'
  | 'MXN'
  | 'NIO'
  | 'PYG'
  | 'PEN'
  | 'DOP'
  | 'UYU'
  | 'VES';

export interface CurrencyInfo {
  code: CurrencyCode;
  // Intl locale for display. The separators a typed amount is read with are
  // spelled out rather than read back from Intl, because a phone's ICU need not
  // agree with what the parser was tested against.
  locale: string;
  decimal: '.' | ',';
  group: ',' | '.' | ' ';
  // Digits after the decimal point that the currency actually uses.
  digits: number;
}

export const CURRENCIES: readonly CurrencyInfo[] = [
  { code: 'USD', locale: 'en-US', decimal: '.', group: ',', digits: 2 },
  { code: 'ARS', locale: 'es-AR', decimal: ',', group: '.', digits: 2 },
  { code: 'BOB', locale: 'es-BO', decimal: ',', group: '.', digits: 2 },
  { code: 'CLP', locale: 'es-CL', decimal: ',', group: '.', digits: 0 },
  { code: 'COP', locale: 'es-CO', decimal: ',', group: '.', digits: 2 },
  { code: 'CRC', locale: 'es-CR', decimal: ',', group: ' ', digits: 2 },
  { code: 'EUR', locale: 'es-ES', decimal: ',', group: '.', digits: 2 },
  { code: 'GTQ', locale: 'es-GT', decimal: '.', group: ',', digits: 2 },
  { code: 'HNL', locale: 'es-HN', decimal: '.', group: ',', digits: 2 },
  { code: 'MXN', locale: 'es-MX', decimal: '.', group: ',', digits: 2 },
  { code: 'NIO', locale: 'es-NI', decimal: '.', group: ',', digits: 2 },
  { code: 'PYG', locale: 'es-PY', decimal: ',', group: '.', digits: 0 },
  { code: 'PEN', locale: 'es-PE', decimal: '.', group: ',', digits: 2 },
  { code: 'DOP', locale: 'es-DO', decimal: '.', group: ',', digits: 2 },
  { code: 'UYU', locale: 'es-UY', decimal: ',', group: '.', digits: 2 },
  { code: 'VES', locale: 'es-VE', decimal: ',', group: '.', digits: 2 },
];

export const DEFAULT_CURRENCY: CurrencyInfo = CURRENCIES[0]!;

export type CurrencyInput = CurrencyInfo | string | null | undefined;

// An unknown or missing code (unset, or written by a newer build) is dollars.
export function currencyInfo(currency: CurrencyInput): CurrencyInfo {
  if (currency && typeof currency === 'object') return currency;
  return CURRENCIES.find((c) => c.code === currency) ?? DEFAULT_CURRENCY;
}

const formats = new Map<CurrencyCode, Intl.NumberFormat>();

function formatFor(info: CurrencyInfo): Intl.NumberFormat {
  let f = formats.get(info.code);
  if (!f) {
    f = new Intl.NumberFormat(info.locale, {
      style: 'currency',
      currency: info.code,
      minimumFractionDigits: info.digits,
      maximumFractionDigits: info.digits,
    });
    formats.set(info.code, f);
  }
  return f;
}

export interface ParseAmountOptions {
  // Digits allowed after the decimal point. Defaults to the currency's own; a
  // tax rate is 8.875 in some places, so it asks for more.
  maxDecimals?: number;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Whole part: plain digits, or digits grouped in threes by the group
// separator. Then an optional decimal separator and fraction. A space-grouped
// format takes any of the spaces a keyboard or a paste produces.
function amountPattern(info: CurrencyInfo): RegExp {
  const group = info.group === ' ' ? '[   ]' : escape(info.group);
  return new RegExp(`^(\\d+|\\d{1,3}(?:${group}\\d{3})+)?(?:${escape(info.decimal)}(\\d*))?$`);
}

// In dollars: "12.50", "1,250", "1,250.00", ".5", "7" -> a number;
// '', '.', '$12', '-5', '1 250', '12,50', '1.250,00', '1,25,000' -> null.
// In euros the separators swap: "12,50" and "1.250,00" read, "12.50" doesn't.
// Returns null rather than a guess, so a caller shows an error instead of
// saving 12.00 for "12,50". Never negative: callers that need a sign carry it.
export function parseAmount(text: string, currency?: CurrencyInput, options: ParseAmountOptions = {}): number | null {
  const info = currencyInfo(currency);
  const maxDecimals = options.maxDecimals ?? info.digits;
  const match = amountPattern(info).exec(text.trim());
  if (!match) return null;
  const integer = (match[1] ?? '').replace(/\D/g, '');
  const fraction = match[2] ?? '';
  if (integer === '' && fraction === '') return null;
  if (fraction.length > maxDecimals) return null;
  const value = Number(`${integer || '0'}.${fraction || '0'}`);
  return Number.isFinite(value) ? value : null;
}

// To the currency's smallest unit: cents for dollars, whole guaraníes.
export function roundMoney(amount: number, currency?: CurrencyInput): number {
  const scale = 10 ** currencyInfo(currency).digits;
  return Math.round(amount * scale) / scale || 0;
}

// 1250 -> "$1,250.00" in dollars, "1250,00 €" in euros; -50 -> "-$50.00".
export function formatMoney(amount: number, currency?: CurrencyInput): string {
  const info = currencyInfo(currency);
  // Round first so a tiny negative reads "$0.00", never "-$0.00".
  return formatFor(info).format(roundMoney(amount, info));
}

// A number written the way parseAmount() reads it back, to seed a text field:
// no grouping, the currency's decimal separator. `fixed` pads to the
// currency's digits (12.5 -> "12.50"); otherwise it's as short as the number.
export function toAmountInput(amount: number, currency?: CurrencyInput, options: { fixed?: boolean } = {}): string {
  const info = currencyInfo(currency);
  const text = options.fixed ? amount.toFixed(info.digits) : String(amount);
  return info.decimal === '.' ? text : text.replace('.', info.decimal);
}

// What an error under an amount field shows as "a number like ...".
export function amountExample(currency?: CurrencyInput): string {
  const info = currencyInfo(currency);
  return info.digits === 0 ? '1250' : toAmountInput(12.5, info, { fixed: true });
}

// Just the symbol, for a prefix inside an input.
export function currencySymbol(currency?: CurrencyInput): string {
  const info = currencyInfo(currency);
  const format = formatFor(info);
  // Some engines' Intl lacks formatToParts; strip the digits from a formatted
  // zero instead of crashing.
  if (typeof format.formatToParts === 'function') {
    const part = format.formatToParts(0).find((p) => p.type === 'currency');
    if (part?.value) return part.value;
  }
  return format.format(0).replace(/[\d\s.,  -]/g, '') || info.code;
}
