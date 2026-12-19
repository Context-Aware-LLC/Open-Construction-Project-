// Receipt parsing — PURE. No react-native, no ML Kit imports. Takes normalized
// text blocks (see ReceiptBlock) as plain data and returns the grand total +
// merchant. This is the single hardest piece of the receipt-OCR feature and the
// most fragile, so it lives here as a testable pure function: the phone app
// wraps the native OCR call and maps its output into ReceiptBlock[]; this file
// never touches a device.
//
// Why layout, not flat text: a spike over real supplier receipts proved the
// naive "largest currency value" heuristic gets fooled repeatedly —
//   1. loyalty year-to-date spend  (Home Depot Pro Xtra prints YTD $thousands)
//   2. "You saved $X" savings lines
//   3. Subtotal picked over Total
//   4. Cash tendered / change due   (e.g. "CASH $20.00" on a $7.64 sale)
// The parser must ANCHOR on the total's label and IGNORE those. Each is locked
// down by a regression test in test/receiptParser.test.ts.
//
//   ┌─────────────────────────────┐
//   │ blocks[] (text + x/y frame) │
//   └──────────────┬──────────────┘
//                  │  extract money tokens ($nn.nn)
//                  ▼
//   ┌─────────────────────────────────────────────┐
//   │ 1. anchored: block matches TOTAL/BALANCE     │  high confidence
//   │    and NOT sub-total/cash/change/saved/ytd   │
//   │    → value in same block, else nearest to    │
//   │      the right / below                        │
//   │ 2. fallback: largest non-excluded money,     │  low confidence
//   │    biased to the bottom of the receipt        │
//   │ 3. none → total undefined                     │  low confidence
//   └─────────────────────────────────────────────┘

export interface ReceiptFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

// One recognized text block, normalized away from the ML Kit shape. `frame` is
// optional because ML Kit occasionally omits geometry; the parser degrades to
// text-order heuristics when it's missing.
export interface ReceiptBlock {
  text: string;
  frame?: ReceiptFrame;
}

export interface ParsedReceipt {
  // Grand total, tax-inclusive (consistent with the Company tax model — we never
  // store a separate per-expense tax). Undefined when nothing usable was found;
  // the caller then drops to the manual form with amount blank.
  total?: number;
  // Best-effort merchant from the top of the receipt. Often wrong; always
  // user-editable on the confirm screen.
  merchant?: string;
  // What was bought, as printed under the receipt's "Description" heading.
  // Undefined when there is no such heading: nothing is guessed from other text.
  description?: string;
  // 'high' when the total was found via a labelled anchor; 'low' when guessed by
  // fallback or not found. The capture flow routes 'low' straight to the manual
  // form (blank amount) rather than prefilling a number we don't trust.
  confidence: 'high' | 'low';
}

// A currency-shaped value: optional $, thousands separators, exactly two
// decimals. The mandatory ".dd" is what keeps phone numbers, dates, store
// numbers, and quantities out.
const MONEY = /\$?\s?(\d{1,3}(?:,\d{3})+|\d+)\.(\d{2})\b/g;

// Blocks whose label marks the grand total. "total" also substring-matches
// "subtotal", which is exactly why EXCLUDE is checked first and wins.
// "please pay": invoice-style receipts from supply houses label the
// grand total "Please Pay This Amount" with no "total" printed anywhere.
// "t[o0]tal": ML Kit reads the O as a zero on some registers ("T0TAL: $")
// — same OCR confusion the USD_TOTAL pattern below already
// tolerates in "USD".
const ANCHOR = /grand\s*t[o0]tal|t[o0]tal\s*due|amount\s*due|balance\s*due|please\s*pay|\bt[o0]tal\b|\bbalance\b/i;

// Lines a total value must never come from. Ordered by how the spike got fooled.
const EXCLUDE =
  /sub\s*-?\s*t[o0]tal|you\s*saved|saving|cash|change|tender|\bytd\b|year.to.date|points|reward|previous|balance\s*forward|account\s*balance|membership|\btip\b|\btax\b|gst|vat/i;

// Promotional / financing notices that mention "total" or a dollar figure but
// are NOT the sale total — e.g. Home Depot's "$62.00 will be removed from your
// total for qualifying spend in 2026." Real receipts proved these falsely
// anchor. Kept separate from EXCLUDE for readability; applied everywhere EXCLUDE
// is, via isExcluded().
const PROMO =
  /removed from|qualif|financ|you\s*could|would\s*have|pre-?approv|promotion|no\s*interest|apply\s+(?:today|now|online)|rewards?\s*member/i;

// A currency-code-prefixed amount ("USD$ 702.04", OCR'd "USO$"/"US0$") is how
// several chains (Home Depot) print the GRAND total specifically. When present
// it's the single strongest signal, and it sidesteps the label/value column
// split (a "SUBTOTAL | SALES TAX | TOTAL" label block sitting apart from its
// values) that defeats plain label anchoring on those receipts.
const USD_TOTAL = /\bus[dob0]\s?\$/i;

function isExcluded(text: string): boolean {
  return EXCLUDE.test(text) || PROMO.test(text);
}

// ML Kit merges a whole label column into ONE multi-line block on real receipts
// ("SUBTOTAL\nSALES TAX\nTOTAL"), so any block-level EXCLUDE check disqualifies
// the total's anchor on every receipt with that layout — the field-observed
// "price never prefills" failure (2026-07-25). Explode blocks into per-line
// pseudo-blocks, splitting the frame's height evenly across lines, so anchor
// and exclusion are judged per printed line. Even splitting is approximate but
// row matching in nearestMoneyValue tolerates it (rowTol ≥ line height).
function explodeLines(blocks: ReceiptBlock[]): ReceiptBlock[] {
  const out: ReceiptBlock[] = [];
  for (const block of blocks) {
    const lines = block.text.split('\n');
    if (lines.length === 1) {
      out.push(block);
      continue;
    }
    const f = block.frame;
    const lineHeight = f ? f.height / lines.length : 0;
    lines.forEach((text, i) => {
      out.push({
        text,
        frame: f ? { x: f.x, y: f.y + i * lineHeight, width: f.width, height: lineHeight } : undefined,
      });
    });
  }
  return out;
}

// Label priority so "Total Due" beats a bare "Balance" when a receipt has both.
function anchorScore(text: string): number {
  const t = text.toLowerCase();
  if (/grand\s*t[o0]tal|t[o0]tal\s*due|amount\s*due|balance\s*due|please\s*pay/.test(t)) return 3;
  if (/\bt[o0]tal\b/.test(t)) return 2;
  if (/\bbalance\b/.test(t)) return 1;
  return 0;
}

interface MoneyToken {
  value: number;
  block: ReceiptBlock;
}

function moneyTokensIn(block: ReceiptBlock): number[] {
  const out: number[] = [];
  // Reset lastIndex — MONEY is a shared /g regex.
  MONEY.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MONEY.exec(block.text)) !== null) {
    const whole = (m[1] ?? '').replace(/,/g, '');
    out.push(parseFloat(`${whole}.${m[2]}`));
  }
  return out;
}

function allMoneyTokens(blocks: ReceiptBlock[]): MoneyToken[] {
  const tokens: MoneyToken[] = [];
  for (const block of blocks) {
    for (const value of moneyTokensIn(block)) tokens.push({ value, block });
  }
  return tokens;
}

// Nearest money value on ANOTHER block, for receipts that split the "Total"
// label from its amount across blocks. Prefer a token on roughly the same row
// (similar y) and to the right; otherwise the closest one below.
function nearestMoneyValue(anchor: ReceiptBlock, tokens: MoneyToken[]): number | undefined {
  if (!anchor.frame) return undefined;
  const af = anchor.frame;
  const rowTol = Math.max(af.height, 12);

  // Same-row candidates rank by Manhattan distance (Δx + Δy), not Δx alone:
  // exploded lines from adjacent printed rows can land inside row tolerance at
  // the same Δx, where only Δy separates the true value from a tax line — but
  // Δy alone is worse (a better-aligned 0.00/tax value loses to
  // the true total that sits modestly closer in x). Both distances matter.
  let best: { value: number; dist: number } | undefined;
  for (const { value, block } of tokens) {
    if (block === anchor || !block.frame) continue;
    const bf = block.frame;
    const dy = Math.abs(bf.y - af.y);
    let dist: number | undefined;
    if (dy <= rowTol && bf.x > af.x) {
      dist = bf.x - af.x + dy; // same row, to the right — the strongest signal
    } else if (bf.y > af.y) {
      dist = bf.y - af.y + 10_000; // below — ranked behind any same-row hit
    }
    if (dist != null && (best === undefined || dist < best.dist)) best = { value, dist };
  }
  return best?.value;
}

// The subtotal, when a receipt prints its label and value in the SAME block
// ("Subtotal $74.40"). Used as a floor: a grand total can never be less than the
// subtotal, so a "total" that comes in under it is an OCR misread (e.g. $81.28
// recognized as "$U1.28" → 1.28) and must be distrusted. Only same-block
// subtotals are trusted — the split label/value layout can't be aligned safely.
function subtotalValue(blocks: ReceiptBlock[]): number | undefined {
  let sub: number | undefined;
  for (const block of blocks) {
    if (!/sub\s*-?\s*t[o0]tal/i.test(block.text)) continue;
    const m = moneyTokensIn(block);
    const last = m[m.length - 1];
    if (last != null) sub = Math.max(sub ?? 0, last);
  }
  return sub;
}

function pickTotal(blocks: ReceiptBlock[], tokens: MoneyToken[]): { total?: number; confidence: 'high' | 'low' } {
  // 0. Currency-code-marked grand total ("USD$ 702.04"). Strongest signal when
  //    present; picks the largest such value in case a code appears more than once.
  // Some registers print the code alone ("USD$") with the amount in the NEXT
  // block rather than the same one — fall back to
  // nearestMoneyValue exactly like the label-anchor path below does for the
  // same split-block layout, instead of silently dropping the strongest signal
  // this receipt has.
  const usd: number[] = [];
  for (const block of blocks) {
    if (!USD_TOTAL.test(block.text) || isExcluded(block.text)) continue;
    const inBlock = moneyTokensIn(block);
    const value = inBlock.length > 0 ? inBlock[inBlock.length - 1] : nearestMoneyValue(block, tokens);
    if (value != null) usd.push(value);
  }
  if (usd.length > 0) return { total: Math.max(...usd), confidence: 'high' };

  const subtotal = subtotalValue(blocks);
  const atLeastSubtotal = (v: number) => subtotal == null || v >= subtotal - 0.001;

  // 1. Anchored candidates — a labelled total line that isn't excluded and isn't
  //    below the subtotal (which would make it an OCR misread, not the total).
  const anchored: { value: number; score: number }[] = [];
  for (const block of blocks) {
    if (!ANCHOR.test(block.text) || isExcluded(block.text)) continue;
    const inBlock = moneyTokensIn(block);
    const value = inBlock.length > 0 ? inBlock[inBlock.length - 1] : nearestMoneyValue(block, tokens);
    if (value != null && atLeastSubtotal(value)) anchored.push({ value, score: anchorScore(block.text) });
  }
  if (anchored.length > 0) {
    anchored.sort((a, b) => b.score - a.score || b.value - a.value);
    return { total: anchored[0]!.value, confidence: 'high' };
  }

  // 2. Fallback — largest money not on an excluded line and not below the
  //    subtotal, biased toward the bottom of the receipt. Low confidence.
  const eligible = tokens.filter((t) => !isExcluded(t.block.text) && atLeastSubtotal(t.value));
  if (eligible.length > 0) {
    eligible.sort((a, b) => {
      const ay = a.block.frame?.y ?? 0;
      const by = b.block.frame?.y ?? 0;
      if (by !== ay) return by - ay; // lower on the page first
      return b.value - a.value;
    });
    return { total: eligible[0]!.value, confidence: 'low' };
  }

  // 3. Nothing usable.
  return { total: undefined, confidence: 'low' };
}

// Looks like a phone / address / url / pure-number line rather than a business
// name. Used to skip past receipt headers to the actual merchant.
function looksLikeNoise(text: string): boolean {
  const t = text.trim();
  if (t.length < 2) return true;
  if (/https?:|www\.|\.com/i.test(t)) return true;
  if (/\d{3}[-.\s]?\d{3,4}/.test(t)) return true; // phone
  // Street address: a leading number followed by a street-type word. Targeted
  // so it skips "123 Main St" without misfiring on names like "7-Eleven".
  if (/^\d+\s+.*\b(st|street|ave|avenue|rd|road|blvd|dr|drive|ln|lane|way|ct|court|hwy|pkwy|suite|ste|unit|#)\b/i.test(t)) return true;
  const letters = (t.match(/[a-z]/gi) || []).length;
  const digits = (t.match(/\d/g) || []).length;
  return digits > letters; // mostly numeric → address / store #
}

// Marketing boilerplate that sits where a business name would sit. These read as
// perfectly good names to looksLikeNoise (letters, no digits, no street type) and
// they win on position, so they must be named explicitly. Every one of these was
// returned as a merchant in field testing.
const BOILERPLATE =
  /^(thank you|welcome|how doers|customer copy|merchant copy|store copy|duplicate|reprint|receipt|invoice|sold to|bill to|survey|www\.)/i;

// Words that end a trade-supplier's name. A line carrying one is almost always
// the business name — this is what generalizes past the hint list below to the
// local yards and supply houses no shipped list could enumerate.
const TRADE_SUFFIX =
  /\b(hardware|lumber|supply|supplies|builders|building|plastics|electric|electrical|plumbing|paint|rental|rentals|equipment|materials|millwork|roofing|masonry)\b/i;

// Merchant hints. A business name is effectively unique to that business —
// nobody prints a competitor's name on their own receipt — so a hint matching
// ANYWHERE on the receipt identifies the merchant no matter which block it landed
// in. That is what makes this work where position-based picking can't: on real
// receipts the name is always present somewhere, just almost never in the
// topmost block. Position was never the signal.
//
// Patterns match a DISTINCTIVE token, never the full name, because ML Kit misreads
// the rest ("BUILGING SUPPLY", a trailing "CO." the canonical name omits).
//
// Slogans and domains count as fingerprints. Home Depot's logo is a graphic that
// OCRs to garbage ("HOMI", "DEPUD", "Ada"), so the slogan "How doers
// get more done" is the ONLY recoverable evidence of who sold the goods.
//
// Specific before generic. Local suppliers are left to learned hints
// (LearnedHint below) rather than shipped here.
// A caller can add its own (parseReceipt's `extra`).
export interface MerchantHint {
  name: string;
  patterns: readonly RegExp[];
  // Tried only after the shipped list: a town name a chain's receipt may carry.
  fallback?: boolean;
}

const MERCHANT_HINTS: readonly MerchantHint[] = [
  { name: 'The Home Depot', patterns: [/home\s*depot/i, /how\s+doers/i] },
  { name: "Lowe's", patterns: [/\blowe'?s\b/i] },
  { name: 'Ace Hardware', patterns: [/\bace\s+hardware/i] },
  { name: 'Harbor Freight', patterns: [/harbor\s*freight/i] },
  { name: 'Menards', patterns: [/\bmenards\b/i] },
  { name: 'Tractor Supply', patterns: [/tractor\s*supply/i] },
  { name: 'Grainger', patterns: [/\bgrainger\b/i] },
  { name: 'Ferguson', patterns: [/\bferguson\b/i] },
  { name: 'Sherwin-Williams', patterns: [/sherwin/i] },
  { name: 'Costco', patterns: [/\bcostco\b/i] },
  { name: 'Best Buy', patterns: [/best\s*buy/i] },
];

// A merchant the user named themselves, remembered against a token found on that
// receipt. Learned hints beat the built-in list: the user's own spelling of their
// own supplier is the ground truth, and no shipped list can know the local yards.
// Persisted by the caller — kept as plain data here so this
// file stays pure and testable (see the header).
export interface LearnedHint {
  // Lowercase, distinctive, found on the receipt AND in the name the user typed.
  token: string;
  // Exactly what the user typed, used verbatim from then on.
  name: string;
}

// Words too generic to identify anyone. Every supplier's receipt carries some of
// these, so learning one would match every future receipt and poison the list.
const GENERIC_TOKENS = new Set([
  'thank',
  'you',
  'your',
  'for',
  'shopping',
  'store',
  'total',
  'sale',
  'cash',
  'card',
  'credit',
  'debit',
  'change',
  'cashier',
  'customer',
  'copy',
  'receipt',
  'invoice',
  'order',
  'item',
  'items',
  'price',
  'amount',
  'date',
  'time',
  'street',
  'avenue',
  'road',
  'suite',
  'return',
  'policy',
  'days',
  'with',
  'from',
  'this',
  'that',
  'the',
  'and',
]);

// Tokens distinctive enough to pin a merchant. Generic words and the trade
// suffixes are dropped — "supply" identifies nobody, "bayside" identifies one
// business. Exported so the learner and the parser agree on what counts.
export function distinctiveTokens(text: string): string[] {
  const seen = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z]+/)) {
    if (raw.length < 4) continue;
    if (GENERIC_TOKENS.has(raw)) continue;
    if (TRADE_SUFFIX.test(raw)) continue;
    seen.add(raw);
  }
  return [...seen];
}

// A hint matching anywhere on the receipt wins outright. Learned hints first.
function matchHint(blocks: ReceiptBlock[], learned: LearnedHint[], extra: readonly MerchantHint[]): string | undefined {
  const haystack = blocks.map((b) => b.text).join('\n');
  const tokens = new Set(distinctiveTokens(haystack));
  for (const { token, name } of learned) {
    if (tokens.has(token)) return name;
  }
  const ordered = [...extra.filter((h) => !h.fallback), ...MERCHANT_HINTS, ...extra.filter((h) => h.fallback)];
  for (const { name, patterns } of ordered) {
    if (patterns.some((p) => p.test(haystack))) return name;
  }
  return undefined;
}

// Receipts shout: "BAYSIDE BUILDERS SUPPLY". Title-case it for display so the
// confirm screen doesn't. Applied only to text lifted off the receipt — hint
// matches already carry the canonical spelling. Words that are ALL-CAPS acronyms
// of 3 letters or fewer are left alone (LLC, CO, INC, ACE).
function titleCase(text: string): string {
  return text
    .split(/\s+/)
    .map((w) => (w.length <= 3 && w === w.toUpperCase() ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    .join(' ');
}

// Every printed line, in reading order, for the two whole-receipt scans below.
function allLines(blocks: ReceiptBlock[]): string[] {
  const ordered = [...blocks].sort((a, b) => (a.frame?.y ?? 0) - (b.frame?.y ?? 0));
  return ordered.flatMap((b) => b.text.split('\n').map((l) => l.trim()));
}

function pickMerchant(blocks: ReceiptBlock[], learned: LearnedHint[], extra: readonly MerchantHint[]): string | undefined {
  // 1. A known merchant, matched anywhere on the page.
  const hinted = matchHint(blocks, learned, extra);
  if (hinted) return hinted;

  const lines = allLines(blocks);

  // 2. Any line that names a trade supplier. Scans every line, not just the top
  //    of a block, because the name routinely sits UNDER a "THANK YOU FOR
  //    SHOPPING AT" header inside the same block. Lines
  //    carrying money are item rows, not the letterhead.
  for (const line of lines) {
    if (!line || looksLikeNoise(line) || BOILERPLATE.test(line)) continue;
    if (/\$?\d+\.\d{2}\b/.test(line)) continue;
    if (TRADE_SUFFIX.test(line)) return titleCase(line);
  }

  // 3. Fall back to the old positional guess: first line that reads like a name.
  for (const line of lines) {
    if (!line || looksLikeNoise(line) || BOILERPLATE.test(line)) continue;
    return titleCase(line);
  }

  // 4. Nothing name-shaped. Return undefined so the confirm screen shows a blank
  //    merchant rather than a confident wrong one — the same
  //    call the total already makes by routing low confidence to a blank amount.
  //    An empty field asks to be filled; a wrong one has to be noticed first, and
  //    passive capture means nobody is looking hard.
  return undefined;
}

// The heading over the item names on a supply house's receipt. ML Kit misreads a
// letter now and then ("DEGCRIPTION"). Either the heading stands alone on its
// line, or the text follows it after a colon.
const DESCRIPTION_LABEL = /^\W*de[sg5]cr[il1]pt[il1][o0]n\s*(?::\s*(.*))?$/i;

// The sums under the items. Narrower than EXCLUDE, whose "tip" and "change" are
// also words in real item names.
const ITEMS_END = /t[o0]tal\b|\btax(?:able)?\b|\bcash\b|\bbalance\b/i;

// The form's field is one line and the text can end up on an invoice.
const MAX_DESCRIPTION = 200;

interface PlacedLine {
  text: string;
  // Along the printed line, and down the receipt, whichever way the photo is turned.
  start: number;
  end: number;
  top: number;
  size: number;
}

// An item's name: has words, and isn't an amount, a date line or the next heading.
function isItemText(text: string): boolean {
  if (DESCRIPTION_LABEL.test(text)) return false;
  if (/\d{1,2}\/\d{1,2}\/\d{2,4}/.test(text)) return false;
  if (/^\W*\$?\s*\d+[.,]\s?\d{2}\b/.test(text)) return false;
  return /[a-z]{3}/i.test(text);
}

// The item names under the "Description" heading, joined into one line. Reads
// down the heading's own column, so prices and units beside it stay out, and
// stops at the first real gap, which is where the items end.
//
// A photo taken sideways has tall, narrow frames: the receipt then runs along x.
// Which way it runs comes from the total, which always prints below the items.
function pickDescription(blocks: ReceiptBlock[]): string | undefined {
  const lines = blocks.flatMap((b) => b.text.split('\n').map((l) => l.trim()));
  for (const line of lines) {
    const inline = DESCRIPTION_LABEL.exec(line)?.[1]?.trim();
    if (inline && isItemText(inline)) return joinItems([inline]);
  }

  const heading = blocks.find((b) => b.frame && b.text.split('\n').some((l) => DESCRIPTION_LABEL.test(l.trim())));
  if (!heading?.frame) return undefined;
  const hf = heading.frame;
  const headingLines = heading.text.split('\n').length;
  const sideways = hf.height / headingLines > hf.width || (headingLines > 1 && hf.height > hf.width * 2);
  const downOf = (f: ReceiptFrame) => (sideways ? f.x : f.y);

  const totals = blocks.filter((b) => b.frame && /t[o0]tal/i.test(b.text)).map((b) => downOf(b.frame!));
  const after = totals.filter((v) => v > downOf(hf)).length;
  const flip = totals.length > 0 && after * 2 < totals.length ? -1 : 1;

  const placed: PlacedLine[] = [];
  for (const { text, frame: f } of blocks) {
    if (!f) continue;
    const parts = text.split('\n');
    const depth = sideways ? f.width : f.height;
    const size = depth / parts.length;
    const first = flip === 1 ? downOf(f) : -(downOf(f) + depth);
    const start = sideways ? f.y : f.x;
    const end = start + (sideways ? f.height : f.width);
    parts.forEach((part, i) => placed.push({ text: part.trim(), start, end, top: first + i * size, size }));
  }

  const head = placed.find((l) => DESCRIPTION_LABEL.test(l.text))!;
  const column = placed
    .filter((l) => l.top > head.top && l.start < head.end && l.end > head.start)
    .sort((a, b) => a.top - b.top);
  const items: string[] = [];
  let last = head;
  for (const line of column) {
    if (ITEMS_END.test(line.text) || line.top - last.top > 3 * Math.max(line.size, last.size)) break;
    if (isItemText(line.text)) items.push(line.text);
    last = line;
  }
  return joinItems(items);
}

function joinItems(items: string[]): string | undefined {
  let out = '';
  for (const raw of items) {
    const item = raw.replace(/^[^\w(.]+/, '').replace(/\s+/g, ' ').trim();
    const next = out ? `${out}, ${item}` : item.slice(0, MAX_DESCRIPTION);
    if (next.length > MAX_DESCRIPTION) break;
    out = next;
  }
  return out || undefined;
}

// `learned` carries the user's own merchant corrections (see LearnedHint). It is
// passed in rather than imported so this file keeps its purity —
// the caller owns the storage, this owns the matching.
export function parseReceipt(
  blocks: ReceiptBlock[],
  learned: LearnedHint[] = [],
  extra: readonly MerchantHint[] = []
): ParsedReceipt {
  if (!blocks || blocks.length === 0) return { confidence: 'low' };
  // Total picking runs on per-line pseudo-blocks (see explodeLines); merchant
  // picking keeps whole blocks — it already reads only each block's first line.
  const lines = explodeLines(blocks);
  const tokens = allMoneyTokens(lines);
  const { total, confidence } = pickTotal(lines, tokens);
  const merchant = pickMerchant(blocks, learned, extra);
  const description = pickDescription(blocks);
  return { total, merchant, ...(description ? { description } : {}), confidence };
}
