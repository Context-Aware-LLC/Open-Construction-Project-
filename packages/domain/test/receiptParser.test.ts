import { describe, expect, it } from 'vitest';
import { parseReceipt, type ReceiptBlock } from '../src/index.ts';

// Synthetic block fixtures that reproduce the failure modes an on-device spike
// surfaced against real supplier receipts. No real receipts are kept in this
// public repository.
//
// Frames are {x, y, width, height}; y increases DOWN the receipt.
function block(text: string, x: number, y: number, width = 120, height = 20): ReceiptBlock {
  return { text, frame: { x, y, width, height } };
}

describe('parseReceipt — spike regressions (must pick the true total)', () => {
  it('#1 ignores Home Depot Pro Xtra loyalty YTD spend', () => {
    const blocks = [
      block('THE HOME DEPOT', 20, 0),
      block('Pro Xtra YTD Spend $4,250.00', 20, 100),
      block('SUBTOTAL $16.12', 20, 200),
      block('TOTAL $17.43', 20, 240),
    ];
    expect(parseReceipt(blocks).total).toBe(17.43);
  });

  it('#2 ignores a "You saved $X" savings line', () => {
    const blocks = [
      block("LOWE'S", 20, 0),
      block('You saved $5.00', 20, 180),
      block('TOTAL $17.43', 20, 240),
    ];
    expect(parseReceipt(blocks).total).toBe(17.43);
  });

  it('#3 picks TOTAL over SUBTOTAL', () => {
    const blocks = [
      block('SUBTOTAL $15.99', 20, 200),
      block('TAX $1.44', 20, 220),
      block('TOTAL $17.43', 20, 240),
    ];
    expect(parseReceipt(blocks).total).toBe(17.43);
  });

  it('#4 ignores cash tendered and change due', () => {
    const blocks = [
      block('TOTAL $7.64', 20, 240),
      block('CASH $20.00', 20, 270),
      block('CHANGE $12.36', 20, 290),
    ];
    expect(parseReceipt(blocks).total).toBe(7.64);
  });
});

describe('parseReceipt — merged label columns (field failure)', () => {
  // ML Kit merges a whole label column into ONE multi-line block on real
  // receipts. Block-level exclusion then disqualified the total's anchor
  // ("TAX"/"SUBTOTAL" in the same block as "TOTAL"), so the price never
  // prefilled — anchoring must be judged per line, not per block.
  it('anchors TOTAL inside a "SUBTOTAL\\nSALES TAX\\nTOTAL" label-column block', () => {
    const blocks = [
      block('THE HOME DEPOT', 20, 0),
      block('SUBTOTAL\nSALES TAX\nTOTAL', 20, 200, 120, 60),
      block('16.12\n1.31\n17.43', 200, 200, 80, 60),
    ];
    const parsed = parseReceipt(blocks);
    expect(parsed.total).toBe(17.43);
    expect(parsed.confidence).toBe('high');
  });

  it('anchors an invoice-style "Please Pay This Amount" with no TOTAL label', () => {
    const blocks = [
      block('Bayside Builders Supply', 20, 0),
      block('SubTotal\nSales Tax', 200, 200, 100, 40),
      block('6.99\n0.65', 320, 200, 60, 40),
      block('Please Pay This\nAmount', 180, 260, 130, 40),
      block('7.64', 330, 262, 60, 20),
    ];
    const parsed = parseReceipt(blocks);
    expect(parsed.total).toBe(7.64);
    expect(parsed.confidence).toBe('high');
  });
});

describe('parseReceipt — confidence + merchant', () => {
  it('reports high confidence when a labelled total is found', () => {
    const parsed = parseReceipt([block('TOTAL $42.10', 20, 240)]);
    expect(parsed.total).toBe(42.1);
    expect(parsed.confidence).toBe('high');
  });

  it('associates a total label with the amount in a neighbouring block on the same row', () => {
    const blocks = [
      block('TOTAL', 20, 240, 60, 20),
      block('$88.00', 200, 242, 60, 20), // same row, to the right
      block('SUBTOTAL', 20, 210, 60, 20),
      block('$80.00', 200, 212, 60, 20),
    ];
    expect(parseReceipt(blocks).total).toBe(88.0);
  });

  it('picks the merchant from the top of the receipt, skipping phone/address noise', () => {
    const blocks = [
      block('555-123-4567', 20, 0),
      block('123 Main St', 20, 20),
      block("Ace Hardware", 20, 40),
      block('TOTAL $9.99', 20, 240),
    ];
    // First non-noise top line wins; phone and mostly-numeric address are skipped.
    expect(parseReceipt(blocks).merchant).toBe('Ace Hardware');
  });

  it('falls back to the largest bottom-of-receipt value with low confidence when no label exists', () => {
    const blocks = [
      block('Item A 3.00', 20, 100),
      block('Item B 4.00', 20, 120),
      block('11.44', 20, 260), // bottom, unlabelled — best guess
    ];
    const parsed = parseReceipt(blocks);
    expect(parsed.total).toBe(11.44);
    expect(parsed.confidence).toBe('low');
  });

  it('returns no total and low confidence for an unreadable receipt', () => {
    expect(parseReceipt([])).toEqual({ confidence: 'low' });
    const noMoney = parseReceipt([block('BLURRY', 20, 0)]);
    expect(noMoney.total).toBeUndefined();
    expect(noMoney.confidence).toBe('low');
  });

  it('does not mistake a phone number or date for money (requires .dd)', () => {
    const blocks = [
      block('Tel 555-1234', 20, 0),
      block('07/04/2026 14:32', 20, 20),
      block('TOTAL $6.00', 20, 240),
    ];
    expect(parseReceipt(blocks).total).toBe(6.0);
  });
});

describe('merchants a caller supplies', () => {
  const blocks = [block('MARIN ACE HARDWARE', 10, 10), block('TOTAL $12.00', 10, 200)];

  it('are matched ahead of the shipped list', () => {
    const extra = [{ name: 'Marin Ace Hardware', patterns: [/marin\s+ace/i] }];
    expect(parseReceipt(blocks, [], extra).merchant).toBe('Marin Ace Hardware');
    expect(parseReceipt(blocks).merchant).toBe('Ace Hardware');
  });

  it('lose to the owner\'s own correction', () => {
    const extra = [{ name: 'Marin Ace Hardware', patterns: [/marin\s+ace/i] }];
    expect(parseReceipt(blocks, [{ token: 'marin', name: 'The corner shop' }], extra).merchant).toBe('The corner shop');
  });
});

describe('a caller’s fallback merchant', () => {
  const extra = [{ name: 'Springfield Supply', patterns: [/springfield/i], fallback: true }];
  const merchant = (...lines: string[]) =>
    parseReceipt(
      lines.map((text, i) => ({ text, frame: { x: 20, y: i * 40, width: 300, height: 20 } })),
      [],
      extra
    ).merchant;

  it('gives way to a shipped chain, and still names its own receipts', () => {
    expect(merchant('COSTCO WHOLESALE', 'SPRINGFIELD', 'TOTAL $17.43')).toBe('Costco');
    expect(merchant('SPRINGFIELD', 'TOTAL $17.43')).toBe('Springfield Supply');
  });
});
