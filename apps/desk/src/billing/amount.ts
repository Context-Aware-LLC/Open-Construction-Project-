import { parseAmount, toAmountInput } from '@open-construction/domain';

// An amount a person types for a line: a discount is written with a minus.
// "-25", "−25" and "(25)" all mean twenty-five off.
export function parseSigned(text: string, currency: string): number | null {
  const t = text.trim();
  const negative = /^[-−–]/.test(t) || /^\(.*\)$/.test(t);
  const amount = parseAmount(t.replace(/^[-−–(]\s*/, '').replace(/\)$/, ''), currency);
  return amount ? (negative ? -amount : amount) : null;
}

export function signedText(amount: number, currency: string): string {
  return `${amount < 0 ? '-' : ''}${toAmountInput(Math.abs(amount), currency, { fixed: true })}`;
}
