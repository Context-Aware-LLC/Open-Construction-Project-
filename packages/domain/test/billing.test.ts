import { describe, expect, it } from 'vitest';
import {
  documentTotals,
  dueDateFrom,
  expenseLine,
  formatInvoiceNumber,
  punchLine,
  totalHours,
  unbilledAmount,
} from '../src/index.ts';

const HOUR = 3_600_000;
const T0 = new Date('2026-07-24T08:00:00Z').getTime();
const at = (h: number) => new Date(T0 + h * HOUR);

describe('punchLine', () => {
  it('bills net hours at the rate, rounded to the currency', () => {
    const line = punchLine({ id: 'p1', start: at(0), end: at(7.5), breaks: [{ start: at(3), end: at(3.5) }] }, 45.5);
    expect(line).toMatchObject({ type: 'punch', punchId: 'p1', description: 'Labor', hours: 7, amount: 318.5 });
    expect(line.serviceDate).toEqual(at(0));
  });

  it('uses the punch note as the description, and a zero rate bills nothing', () => {
    expect(punchLine({ id: 'p1', start: at(0), end: at(1), notes: '  Hung doors ' }, null)).toMatchObject({
      description: 'Hung doors',
      amount: 0,
      hours: 1,
    });
  });

  it('rounds to whole units for zero-decimal currencies', () => {
    expect(punchLine({ id: 'p1', start: at(0), end: at(1.25) }, 10001, 'CLP').amount).toBe(12501);
  });
});

describe('expenseLine', () => {
  it('falls back from description to merchant to "Expense"', () => {
    expect(expenseLine({ id: 'e1', amount: 12.345, date: at(0), description: 'Screws' })).toMatchObject({
      type: 'expense',
      expenseId: 'e1',
      description: 'Screws',
      amount: 12.35,
    });
    expect(expenseLine({ id: 'e1', amount: 5, date: at(0), merchant: 'Lumber yard' }).description).toBe('Lumber yard');
    expect(expenseLine({ id: 'e1', amount: 5, date: at(0) }).description).toBe('Expense');
  });
});

describe('documentTotals', () => {
  it('sums lines and applies the snapshotted tax rate', () => {
    expect(documentTotals([{ amount: 100 }, { amount: 50.255 }], 8.875)).toEqual({
      subtotal: 150.26,
      taxAmount: 13.34,
      total: 163.6,
    });
  });

  it('has no tax without a rate, and ignores non-finite amounts', () => {
    expect(documentTotals([{ amount: 10 }, { amount: Number.NaN }], 0)).toEqual({ subtotal: 10, taxAmount: 0, total: 10 });
    expect(documentTotals([], null)).toEqual({ subtotal: 0, taxAmount: 0, total: 0 });
  });
});

describe('numbers, dates, hours', () => {
  it('pads invoice numbers to three digits', () => {
    expect(formatInvoiceNumber(7)).toBe('007');
    expect(formatInvoiceNumber(1234)).toBe('1234');
    expect(formatInvoiceNumber(null)).toBe('');
  });

  it('dates the due date from payment terms', () => {
    expect(dueDateFrom(at(0), 30)).toEqual(new Date(T0 + 30 * 86_400_000));
    expect(dueDateFrom(at(0), 0)).toBeNull();
    expect(dueDateFrom(at(0), null)).toBeNull();
  });

  it('totals hours across lines', () => {
    expect(totalHours([{ hours: 1.1 }, { hours: 2.2 }, {}])).toBe(3.3);
  });

  it('values unbilled work: finished hours at the rate plus expenses', () => {
    const punches = [
      { start: at(0), end: at(2) },
      { start: at(3) }, // still open: counts nothing
    ];
    expect(unbilledAmount(punches, [{ amount: 19.99 }], 50)).toBe(119.99);
  });
});
