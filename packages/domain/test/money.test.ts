import { describe, expect, it } from 'vitest';
import {
  CURRENCIES,
  amountExample,
  currencyInfo,
  currencySymbol,
  formatMoney,
  parseAmount,
  roundMoney,
  toAmountInput,
} from '../src/index.ts';

// Ported from the Pocket Secretary app's money tests. The app kept the currency
// as module state; here every call names it, so a server can answer for many
// companies at once.

describe('parseAmount (US format)', () => {
  it.each([
    ['12.50', 12.5],
    ['1,250', 1250],
    ['1,250.00', 1250],
    ['1,250,000', 1250000],
    ['1250.50', 1250.5],
    ['65', 65],
    ['0', 0],
    ['.5', 0.5],
    ['12.', 12],
    ['  12.50  ', 12.5],
    ['007', 7],
  ])('reads %p as %p', (text, expected) => {
    expect(parseAmount(text)).toBe(expected);
    expect(parseAmount(text, 'USD')).toBe(expected);
  });

  it.each([
    [''], ['   '], ['.'], [','], ['abc'], ['12abc'], ['$12.50'], ['12.50 USD'], ['-5'], ['+5'],
    ['1 250'], ['12.5.0'], ['1,25,000'], ['1,250.00.00'], ['12.345'], ['1e3'], ['NaN'], ['Infinity'],
    // Comma decimals are rejected, never read as their whole part or as
    // thousands: parseFloat('12,50') is 12.
    ['12,50'], ['0,5'], [',5'], ['1.250,00'], ['1250,50'],
  ])('rejects %p', (text) => {
    expect(parseAmount(text)).toBeNull();
  });

  it('takes more decimals when asked, for tax rates', () => {
    expect(parseAmount('8.875', 'USD', { maxDecimals: 3 })).toBe(8.875);
    expect(parseAmount('8.8755', 'USD', { maxDecimals: 3 })).toBeNull();
    expect(parseAmount('8,5', 'USD', { maxDecimals: 3 })).toBeNull();
    expect(parseAmount('8,875', 'USD', { maxDecimals: 3 })).toBe(8875);
  });
});

describe('parseAmount (comma-decimal currencies)', () => {
  it('reads euros the Spanish way and refuses the US way', () => {
    expect(parseAmount('12,50', 'EUR')).toBe(12.5);
    expect(parseAmount('1.250,00', 'EUR')).toBe(1250);
    expect(parseAmount('1250', 'EUR')).toBe(1250);
    expect(parseAmount(',5', 'EUR')).toBe(0.5);
    expect(parseAmount('12.50', 'EUR')).toBeNull();
    expect(parseAmount('1,250.00', 'EUR')).toBeNull();
    expect(parseAmount('12,345', 'EUR')).toBeNull();
    expect(parseAmount('8,875', 'EUR', { maxDecimals: 3 })).toBe(8.875);
  });

  it('groups colones with a space, whichever space the keyboard sends', () => {
    expect(parseAmount('1 250,50', 'CRC')).toBe(1250.5);
    expect(parseAmount('1 250,50', 'CRC')).toBe(1250.5);
    expect(parseAmount('1 250', 'CRC')).toBe(1250);
    expect(parseAmount('1.250,50', 'CRC')).toBeNull();
  });

  it('takes no decimals for guaraníes unless asked', () => {
    expect(parseAmount('125.000', 'PYG')).toBe(125000);
    expect(parseAmount('125000', 'PYG')).toBe(125000);
    expect(parseAmount('125000,', 'PYG')).toBe(125000);
    expect(parseAmount('12,5', 'PYG')).toBeNull();
    expect(parseAmount('8,5', 'PYG', { maxDecimals: 4 })).toBe(8.5);
  });

  it('reads soles like dollars', () => {
    expect(parseAmount('1,250.50', 'PEN')).toBe(1250.5);
    expect(parseAmount('12,50', 'PEN')).toBeNull();
  });
});

describe('formatMoney', () => {
  it('formats US dollars by default', () => {
    expect(formatMoney(1250)).toBe('$1,250.00');
    expect(formatMoney(12.5)).toBe('$12.50');
    expect(formatMoney(0)).toBe('$0.00');
  });

  it('puts a negative sign in front of the symbol', () => {
    expect(formatMoney(-50)).toBe('-$50.00');
  });

  it('never prints a negative zero', () => {
    expect(formatMoney(-0.001)).toBe('$0.00');
    expect(formatMoney(-0)).toBe('$0.00');
  });

  it('rounds to cents', () => {
    expect(formatMoney(0.1 + 0.2)).toBe('$0.30');
  });

  // Spaces in Intl output are NBSPs, and which one varies by ICU version.
  const plain = (s: string) => s.replace(/[  ]/g, ' ');

  it.each([
    ['EUR', '12.500,50 €'],
    ['PEN', 'S/ 12,500.50'],
    ['GTQ', 'Q 12,500.50'],
    ['PYG', 'Gs. 12.501'],
    ['BOB', 'Bs 12.500,50'],
    ['MXN', '$12,500.50'],
    ['ARS', '$ 12.500,50'],
    ['CLP', '$12.501'],
    ['DOP', 'RD$12,500.50'],
  ])('formats %s in its own format', (code, expected) => {
    expect(plain(formatMoney(12500.5, code))).toBe(expected);
  });

  it('formats every currency it offers, with a symbol and its own digits', () => {
    for (const info of CURRENCIES) {
      const text = formatMoney(1, info);
      expect(text).toMatch(/1/);
      expect(text.includes(info.decimal)).toBe(info.digits > 0);
      expect(currencySymbol(info)).not.toBe('');
    }
  });

  it('falls back to dollars for an unknown or missing code', () => {
    expect(currencyInfo('XYZ').code).toBe('USD');
    expect(currencyInfo(undefined).code).toBe('USD');
    expect(currencyInfo(null).code).toBe('USD');
  });
});

describe('roundMoney', () => {
  it('rounds to the currency’s smallest unit', () => {
    expect(roundMoney(12.345)).toBe(12.35);
    expect(roundMoney(12500.5, 'PYG')).toBe(12501);
    expect(roundMoney(-0.4, 'PYG')).toBe(0);
  });
});

describe('toAmountInput', () => {
  it('writes what parseAmount reads back', () => {
    for (const info of CURRENCIES) {
      for (const n of [0, 12.5, 1250, 8.875]) {
        expect(parseAmount(toAmountInput(n, info), info, { maxDecimals: 4 })).toBe(n);
      }
      expect(parseAmount(toAmountInput(1250.5, info, { fixed: true }), info, { maxDecimals: 4 })).toBe(
        roundMoney(1250.5, info)
      );
      expect(parseAmount(amountExample(info), info)).not.toBeNull();
    }
  });

  it('pads to the currency’s digits when fixed', () => {
    expect(toAmountInput(12.5, 'USD', { fixed: true })).toBe('12.50');
    expect(toAmountInput(12.5, 'EUR', { fixed: true })).toBe('12,50');
    expect(amountExample('EUR')).toBe('12,50');
    expect(toAmountInput(0, 'PYG', { fixed: true })).toBe('0');
    expect(amountExample('PYG')).toBe('1250');
  });
});

describe('currencySymbol', () => {
  it('returns the symbol alone', () => {
    expect(currencySymbol()).toBe('$');
    expect(currencySymbol('EUR')).toBe('€');
  });
});
