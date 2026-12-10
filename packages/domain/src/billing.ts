// Invoice and report arithmetic: the lines a punch or expense becomes, and the
// totals over them. Line items are a snapshot taken when they are added, not a
// live view of the records behind them, so a sent document never changes when
// its source punch or expense is edited later (and the database refuses such an
// edit anyway: the billing lock).
//
// Tax is a single company rate, snapshotted onto each invoice when it is made,
// so changing the company's setting later never rewrites an existing invoice.
import { roundMoney, type CurrencyInput } from './money.ts';
import { punchHours, type PunchLike } from './punches.ts';
import { toDate, type TimeLike } from './time.ts';

export type LineType = 'punch' | 'expense' | 'custom';

export interface BillingLine {
  type: LineType;
  // The source record for punch/expense lines; absent on a custom line (a trip
  // charge, a discount, a flat price) that has nothing behind it.
  punchId?: string | null;
  expenseId?: string | null;
  description: string;
  serviceDate?: Date | null;
  amount: number;
  hours?: number | null;
}

export interface PunchForLine extends PunchLike {
  id: string;
  notes?: string | null;
}

export interface ExpenseForLine {
  id: string;
  amount: number;
  date: TimeLike;
  description?: string | null;
  merchant?: string | null;
}

export function punchLine(punch: PunchForLine, hourlyRate: number | null | undefined, currency?: CurrencyInput): BillingLine {
  const hours = punchHours(punch);
  return {
    type: 'punch',
    punchId: punch.id,
    description: punch.notes?.trim() || 'Labor',
    serviceDate: toDate(punch.start),
    amount: roundMoney(hours * (hourlyRate ?? 0), currency),
    hours,
  };
}

export function expenseLine(expense: ExpenseForLine, currency?: CurrencyInput): BillingLine {
  return {
    type: 'expense',
    expenseId: expense.id,
    description: expense.description?.trim() || expense.merchant?.trim() || 'Expense',
    serviceDate: toDate(expense.date),
    amount: roundMoney(expense.amount, currency),
  };
}

export interface Totals {
  subtotal: number;
  taxAmount: number;
  total: number;
}

// Tax follows the rate snapshotted on the document, as a percentage (8.875 for
// 8.875%). No rate, or 0, means no tax line.
export function documentTotals(
  lines: readonly Pick<BillingLine, 'amount'>[],
  taxRate?: number | null,
  currency?: CurrencyInput
): Totals {
  const subtotal = roundMoney(
    lines.reduce((sum, l) => sum + (Number.isFinite(l.amount) ? l.amount : 0), 0),
    currency
  );
  const hasTax = typeof taxRate === 'number' && taxRate > 0;
  const taxAmount = hasTax ? roundMoney(subtotal * (taxRate / 100), currency) : 0;
  return { subtotal, taxAmount, total: hasTax ? roundMoney(subtotal + taxAmount, currency) : subtotal };
}

// A report's headline number: how many hours it covers.
export function totalHours(lines: readonly Pick<BillingLine, 'hours'>[]): number {
  return Math.round(lines.reduce((sum, l) => sum + (l.hours ?? 0), 0) * 100) / 100;
}

// Invoice numbers are a per-company sequence claimed when an invoice is issued,
// never on a draft, so drafts that are thrown away leave no gaps. Printed
// zero-padded to three digits: 7 -> "007", 1234 -> "1234".
export const INVOICE_NUMBER_PAD = 3;

export function formatInvoiceNumber(sequence: number | null | undefined): string {
  if (sequence == null) return '';
  return String(sequence).padStart(INVOICE_NUMBER_PAD, '0');
}

// Due date from payment terms: issue time plus whole days. None without terms.
export function dueDateFrom(issuedAt: Date, paymentTermsDays: number | null | undefined): Date | null {
  if (typeof paymentTermsDays !== 'number' || paymentTermsDays <= 0) return null;
  return new Date(issuedAt.getTime() + paymentTermsDays * 86_400_000);
}

// What finished, unbilled work on a job is worth: hours at the job's rate plus
// expenses. Open punches count nothing until they close.
export function unbilledAmount(
  punches: readonly PunchLike[],
  expenses: readonly Pick<ExpenseForLine, 'amount'>[],
  hourlyRate: number | null | undefined,
  currency?: CurrencyInput
): number {
  const labor = punches.reduce((sum, p) => sum + punchHours(p) * (hourlyRate ?? 0), 0);
  const spend = expenses.reduce((sum, e) => sum + e.amount, 0);
  return roundMoney(labor + spend, currency);
}
