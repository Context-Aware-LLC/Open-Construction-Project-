// Draws a printable invoice or report as a Letter-size PDF. What it says is
// decided in packages/client (print.ts); this is only where things go. The
// layout follows the phone app's printed invoice, at the same sizes.
import fontkit from 'npm:@pdf-lib/fontkit@1.1.1';
import {
  degrees,
  fill,
  PDFDocument,
  type PDFFont,
  type PDFImage,
  type PDFPage,
  PDFString,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
  setCharacterSpacing,
  setFillingRgbColor,
} from 'npm:pdf-lib@1.17.1';
import qrcode from 'npm:qrcode-generator@2.0.4';
import type { Font, Printable } from '../../../packages/client/src/print.ts';

const W = 612;
const H = 792;
const M = 40;
const INNER = W - 2 * M;
// The footer's strip at the bottom of every page.
const FOOT = 30;
const BOTTOM = H - M - FOOT;

const hex = (h: string) => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);
const INK = hex('#26211c');
const SOFT = hex('#5c554c');
const FAINT = hex('#7a7267');
const RULE = hex('#e2dcce');
type Color = typeof INK;

const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

// Only the chosen family is loaded.
const FAMILIES: Record<Font, () => Promise<{ regular: string; bold: string }>> = {
  sans: () => import('./fonts/sans.ts'),
  serif: () => import('./fonts/serif.ts'),
  mono: () => import('./fonts/mono.ts'),
};

// A font that remembers how wide each character is, and what it can't print.
class Face {
  private readonly widths = new Map<string, number>();
  private readonly has: Set<number>;
  constructor(readonly font: PDFFont) {
    this.has = new Set(font.getCharacterSet());
  }
  // Emoji and invisible marks go; any other character the font lacks is "?".
  clean(text: string): string {
    let out = '';
    for (const ch of text.normalize('NFC').replace(/\s/g, ' ')) {
      if (this.has.has(ch.codePointAt(0)!)) out += ch;
      else if (!/[\p{Extended_Pictographic}\p{M}\p{C}]/u.test(ch)) out += '?';
    }
    return out;
  }
  width(text: string, size: number): number {
    let w = 0;
    for (const ch of text) {
      let c = this.widths.get(ch);
      if (c === undefined) this.widths.set(ch, (c = this.font.widthOfTextAtSize(ch, 1)));
      w += c;
    }
    return w * size;
  }
  // Lines no wider than `max`; a word longer than a line breaks inside it.
  wrap(text: string, size: number, max: number): string[] {
    const lines: string[] = [];
    for (const typed of text.split(/\r?\n/)) {
      let line = '';
      for (let word of this.clean(typed).split(' ')) {
        const joined = line ? `${line} ${word}` : word;
        if (this.width(joined, size) <= max) {
          line = joined;
          continue;
        }
        if (line) lines.push(line);
        while (this.width(word, size) > max) {
          const chars = [...word];
          let n = 1;
          while (n < chars.length && this.width(chars.slice(0, n + 1).join(''), size) <= max) n++;
          lines.push(chars.slice(0, n).join(''));
          word = chars.slice(n).join('');
        }
        line = word;
      }
      lines.push(line);
    }
    return lines;
  }
}

// ---------------------------------------------------------------------------
// Pictures

interface Picture {
  image: PDFImage;
  // As it should be seen, which a camera may have stored on its side.
  width: number;
  height: number;
  turn: 0 | 90 | 180 | 270;
}

// How a camera says it was held: the Orientation tag of a JPEG's EXIF block.
function jpegTurn(b: Uint8Array): Picture['turn'] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  try {
    for (let at = 2; b[at] === 0xff && b[at + 1] !== 0xda; at += 2 + v.getUint16(at + 2)) {
      if (b[at + 1] !== 0xe1 || v.getUint32(at + 4) !== 0x45786966) continue;
      const tiff = at + 10;
      const little = v.getUint16(tiff) === 0x4949;
      const dir = tiff + v.getUint32(tiff + 4, little);
      for (let i = 0, n = v.getUint16(dir, little); i < n; i++) {
        const entry = dir + 2 + i * 12;
        if (v.getUint16(entry, little) !== 0x0112) continue;
        return ({ 3: 180, 6: 90, 8: 270 } as const)[v.getUint16(entry + 8, little) as 3 | 6 | 8] ?? 0;
      }
    }
  } catch {
    // A broken EXIF block says nothing about the picture.
  }
  return 0;
}

// A PNG has to be unpacked, which costs time in proportion to its pixels (a
// 2000 x 2000 one is about a second of the function's two), and a small file can
// claim a huge picture. A JPEG is copied in as it is, so only PNGs are counted:
// each document gets this many pixels of them in all.
const PNG_PIXEL_BUDGET = 1_500_000;

async function picture(doc: PDFDocument, b: Uint8Array, budget = { png: PNG_PIXEL_BUDGET }): Promise<Picture | null> {
  try {
    if (b[0] === 0xff && b[1] === 0xd8) {
      const image = await doc.embedJpg(b);
      const turn = jpegTurn(b);
      const side = turn === 90 || turn === 270;
      return { image, turn, width: side ? image.height : image.width, height: side ? image.width : image.height };
    }
    if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50) {
      const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
      const pixels = v.getUint32(16) * v.getUint32(20);
      if (pixels > budget.png) return null;
      budget.png -= pixels;
      const image = await doc.embedPng(b);
      return { image, turn: 0, width: image.width, height: image.height };
    }
  } catch (err) {
    console.error('unreadable picture', err);
  }
  return null;
}

// ---------------------------------------------------------------------------
// The sheet: a cursor moving down, from page to page

type Align = 'left' | 'right' | 'center';
interface TextAt {
  x: number;
  top: number;
  size: number;
  face?: Face;
  color?: Color;
  align?: Align;
  // The height of the line's box.
  line?: number;
  spacing?: number;
}

class Sheet {
  page!: PDFPage;
  // Down from the top of the page.
  y = M;
  constructor(
    readonly doc: PDFDocument,
    readonly regular: Face,
    readonly bold: Face,
    readonly watermark: string | null
  ) {
    this.next();
  }

  next() {
    this.page = this.doc.addPage([W, H]);
    this.y = M;
    if (!this.watermark) return;
    const text = this.bold.clean(this.watermark);
    const size = Math.min(130, (130 * 560) / this.bold.width(text, 130));
    const half = this.bold.width(text, size) / 2;
    const tilt = Math.PI / 4;
    this.page.drawText(text, {
      x: W / 2 - half * Math.cos(tilt) + (size / 3) * Math.sin(tilt),
      y: H / 2 - half * Math.sin(tilt) - (size / 3) * Math.cos(tilt),
      size,
      font: this.bold.font,
      color: hex('#f1ede4'),
      rotate: degrees(45),
    });
  }

  // Starts a new page unless `height` still fits on this one.
  need(height: number) {
    if (this.y + height > BOTTOM && this.y > M) this.next();
  }

  text(text: string, at: TextAt) {
    const face = at.face ?? this.regular;
    const shown = face.clean(text);
    if (!shown) return;
    const spacing = at.spacing ?? 0;
    const wide = face.width(shown, at.size) + spacing * ([...shown].length - 1);
    const x = at.align === 'right' ? at.x - wide : at.align === 'center' ? at.x - wide / 2 : at.x;
    const line = at.line ?? at.size * 1.5;
    if (spacing) this.page.pushOperators(pushGraphicsState(), setCharacterSpacing(spacing));
    // The baseline that centres the letters in the line's box.
    this.page.drawText(shown, { x, y: H - at.top - line / 2 - at.size * 0.35, size: at.size, font: face.font, color: at.color ?? INK });
    if (spacing) this.page.pushOperators(popGraphicsState());
  }

  // Lines down from `top`; returns where they end.
  lines(lines: string[], at: TextAt): number {
    const line = at.line ?? at.size * 1.5;
    lines.forEach((l, i) => this.text(l, { ...at, top: at.top + i * line }));
    return at.top + lines.length * line;
  }

  rule(top: number, color: Color, thickness: number, x = M, width = INNER) {
    this.page.drawRectangle({ x, y: H - top - thickness, width, height: thickness, color });
  }

  link(url: string, x: number, top: number, width: number, height: number) {
    const annotation = this.doc.context.register(
      this.doc.context.obj({
        Type: 'Annot',
        Subtype: 'Link',
        Rect: [x, H - top - height, x + width, H - top],
        Border: [0, 0, 0],
        A: { Type: 'Action', S: 'URI', URI: PDFString.of(url.replace(/[\\()]/g, (c) => `\\${c}`)) },
      })
    );
    this.page.node.addAnnot(annotation);
  }

  picture(p: Picture, x: number, top: number, width: number, height: number) {
    const y = H - top - height;
    // Turned about its corner, then moved so it fills the same box.
    const at = {
      0: { x, y, width, height },
      90: { x, y: y + height, width: height, height: width },
      180: { x: x + width, y: y + height, width, height },
      270: { x: x + width, y, width: height, height: width },
    }[p.turn];
    this.page.drawImage(p.image, { ...at, rotate: degrees(-p.turn) });
  }

  // A QR code with its quiet zone, `size` on a side.
  code(url: string, x: number, top: number, size: number) {
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    const n = qr.getModuleCount();
    const cell = size / (n + 8);
    const ops = [];
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!qr.isDark(r, c)) continue;
        const from = c;
        while (c + 1 < n && qr.isDark(r, c + 1)) c++;
        ops.push(rectangle(x + (from + 4) * cell, H - top - (r + 5) * cell, (c - from + 1) * cell, cell));
      }
    }
    this.page.drawRectangle({ x, y: H - top - size, width: size, height: size, color: rgb(1, 1, 1) });
    this.page.pushOperators(pushGraphicsState(), setFillingRgbColor(0, 0, 0), ...ops, fill(), popGraphicsState());
  }
}

// ---------------------------------------------------------------------------

const SMALL = { size: 11, line: 16 };
const BODY = { size: 13, line: 19 };

export async function renderPdf(p: Printable, photos: Uint8Array[]): Promise<{ pdf: Uint8Array; photosLeftOut: number }> {
  const family = await FAMILIES[p.font]();
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const regular = new Face(await doc.embedFont(bytes(family.regular), { subset: true }));
  const bold = new Face(await doc.embedFont(bytes(family.bold), { subset: true }));
  const accent = hex(p.accent);
  const s = new Sheet(doc, regular, bold, p.watermark);

  doc.setTitle(p.fileName.replace(/\.pdf$/, ''), { showInWindowTitleBar: true });
  doc.setLanguage(p.language);
  doc.setProducer('Open Construction');
  doc.setCreator('Open Construction');
  if (p.businessName) doc.setAuthor(p.businessName);

  const logo = p.logo ? await picture(doc, bytes(p.logo.slice(p.logo.indexOf(',') + 1))) : null;
  header(s, p, logo, accent);
  for (const section of p.sections) table(s, section, accent);
  totals(s, p, accent);
  payment(s, p);
  if (p.notes) notes(s, p.notes);
  const photosLeftOut = await photoGrid(s, p.photosLabel, photos);
  footers(s, p);

  return { pdf: await doc.save(), photosLeftOut };
}

function label(s: Sheet, text: string, x: number, top: number, align: Align = 'left'): number {
  s.text(text.toUpperCase(), { x, top, ...SMALL, face: s.bold, color: FAINT, align, spacing: 0.8 });
  return top + 22;
}

const LOGO = 90;
const NAME = { size: 20, line: 26 };

function header(s: Sheet, p: Printable, logo: Picture | null, accent: Color) {
  const centered = !!logo && p.logoPlacement === 'center';

  // The logo, with the business name under it.
  let stack = { width: 0, bottom: s.y };
  if (logo) {
    const scale = Math.min(LOGO / logo.width, LOGO / logo.height);
    const w = logo.width * scale;
    const h = logo.height * scale;
    const name = p.businessName ? s.bold.wrap(p.businessName, NAME.size, 200) : [];
    const align = p.logoPlacement;
    const x = align === 'left' ? M : align === 'right' ? W - M : W / 2;
    s.picture(logo, align === 'left' ? x : align === 'right' ? x - w : x - w / 2, s.y, w, h);
    const bottom = name.length ? s.lines(name, { x, top: s.y + h + 8, ...NAME, face: s.bold, align }) : s.y + h;
    stack = { width: Math.max(w, ...name.map((l) => s.bold.width(l, NAME.size))) + 16, bottom };
  }
  const left = M + (p.logoPlacement === 'left' ? stack.width : 0);
  const right = W - M - (p.logoPlacement === 'right' ? stack.width : 0);
  const side = centered ? INNER / 2 - 110 : (right - left) / 2 - 8;

  // The business, down the left.
  let a = s.y;
  if (p.businessName && !logo) a = s.lines(s.bold.wrap(p.businessName, NAME.size, side), { x: left, top: a, ...NAME, face: s.bold }) + 4;
  for (const line of p.from) a = s.lines(s.regular.wrap(line, BODY.size, side), { x: left, top: a, ...BODY, color: SOFT });

  // The document, down the right.
  let b = s.y;
  if (p.title) {
    const size = Math.min(28, (28 * (side - 24)) / Math.max(1, s.bold.width(s.bold.clean(p.title), 28)));
    s.text(p.title, { x: right, top: b, size, line: 36, face: s.bold, color: accent, align: 'right', spacing: size / 14 });
    b += 40;
  }
  if (p.period) b = s.lines(s.regular.wrap(p.period, 12, side), { x: right, top: b, size: 12, line: 17, color: SOFT, align: 'right' }) + 4;
  if (p.status) {
    const text = s.bold.clean(p.status.toUpperCase());
    const w = s.bold.width(text, 11) + 0.5 * text.length + 20;
    s.page.drawSvgPath(`M 11 0 H ${w - 11} A 11 11 0 0 1 ${w - 11} 22 H 11 A 11 11 0 0 1 11 0 Z`, { x: right - w, y: H - b, color: hex('#f3ead6') });
    s.text(text, { x: right - 10, top: b, size: 11, line: 22, face: s.bold, color: hex('#7a6a3d'), align: 'right', spacing: 0.5 });
    b += 28;
  }
  if (p.due) {
    s.text(p.due, { x: right, top: b, ...BODY, color: SOFT, align: 'right' });
    b += BODY.line;
  }
  const billTo = (x: number, top: number, width: number, align: Align): number => {
    let y = label(s, p.billToLabel, x, top, align);
    for (const line of p.billTo) y = s.lines(s.regular.wrap(line, BODY.size, width), { x, top: y, ...BODY, align });
    return y;
  };
  // With the logo in the middle, the customer balances the business.
  if (centered && p.billTo.length) b = billTo(right, b + 8, side, 'right');
  s.y = Math.max(a, b, stack.bottom) + 32;
  if (!centered && p.billTo.length) s.y = billTo(M, s.y, INNER, 'left') + 24;
}

// Where the figures line up, whatever is in them, so every job on a report
// shares the same columns.
const AMOUNT = W - M - 6;
const HOURS = AMOUNT - 104;
const KIND = HOURS - 140;

function table(s: Sheet, section: Printable['sections'][number], accent: Color) {
  const report = !!section.heading;
  if (report) {
    const name = s.bold.wrap(section.heading, 18, INNER - 130);
    const caption = section.caption ? s.regular.wrap(section.caption, SMALL.size, INNER - 130) : [];
    // A heading stays with its first line.
    s.need(name.length * 24 + caption.length * SMALL.line + 60);
    s.text(section.total, { x: W - M, top: s.y, size: 17, line: 24, face: s.bold, align: 'right' });
    s.y = s.lines(name, { x: M, top: s.y, size: 18, line: 24, face: s.bold });
    s.y = s.lines(caption, { x: M, top: s.y, ...SMALL, color: SOFT }) + 6;
  }
  s.rule(s.y, accent, 2);
  s.y += 2;
  const width = (report ? KIND : HOURS - 60) - M - 18;
  for (const l of section.lines) {
    const description = s.bold.wrap(l.description, BODY.size, width);
    const height = description.length * BODY.line + (l.date ? 2 + SMALL.line : 0) + 20;
    s.need(height);
    const top = s.y + 10;
    const end = s.lines(description, { x: M + 6, top, ...BODY, face: s.bold });
    if (l.date) s.text(l.date, { x: M + 6, top: end + 2, ...SMALL, color: FAINT });
    if (report) s.text(l.type, { x: KIND, top, size: SMALL.size, line: BODY.line, color: SOFT });
    s.text(l.hours, { x: HOURS, top, ...BODY, align: 'right' });
    s.text(l.amount, { x: AMOUNT, top, ...BODY, align: 'right' });
    s.y += height;
    s.rule(s.y, RULE, 1);
    s.y += 1;
  }
  if (report) s.y += 26;
}

function totals(s: Sheet, p: Printable, accent: Color) {
  const size = (grand: boolean) => (grand ? 18 : BODY.size);
  const width = Math.max(200, ...p.totals.map((t) => s.bold.width(s.bold.clean(t.label + t.value), size(t.grand)) + 40));
  s.need(20 + p.totals.length * 25 + 30);
  if (!p.sections[0]?.heading) s.y += 20;
  for (const t of p.totals) {
    const at = t.grand ? { size: 18, line: 27, face: s.bold } : BODY;
    if (t.grand) {
      s.rule(s.y + 4, accent, 2, W - M - width, width);
      s.y += 10;
    }
    s.y += 6;
    s.text(t.label, { x: W - M - width, top: s.y, ...at });
    s.text(t.value, { x: W - M, top: s.y, ...at, align: 'right' });
    s.y += at.line;
  }
}

const CODE = 104;

function payment(s: Sheet, p: Printable) {
  if (p.pay.length) {
    const lines = p.pay.map((m) => ({ ...m, shown: s.regular.wrap(m.text, BODY.size, INNER) }));
    const codes = p.pay.filter((m) => m.codeLabel && m.url);
    s.need(28 + 22 + lines.reduce((n, l) => n + l.shown.length * BODY.line, 0) + (codes.length ? CODE + 30 : 0));
    s.y = label(s, p.payLabel, M, s.y + 28);
    for (const l of lines) {
      const top = s.y;
      s.y = s.lines(l.shown, { x: M, top, ...BODY });
      if (!l.url) continue;
      const widths = l.shown.map((t) => s.regular.width(t, BODY.size));
      widths.forEach((w, i) => s.rule(top + (i + 1) * BODY.line - 3, INK, 0.7, M, w));
      s.link(l.url, M, top, Math.max(...widths), s.y - top);
    }
    if (codes.length) {
      s.y += 12;
      codes.forEach((c, i) => {
        const x = M + i * (CODE + 20);
        s.code(c.url!, x, s.y, CODE);
        s.link(c.url!, x, s.y, CODE, CODE);
        s.text(s.regular.wrap(c.codeLabel!, 10, CODE)[0]!, { x, top: s.y + CODE + 2, size: 10, line: 14, color: FAINT });
      });
      s.y += CODE + 18;
    }
  }
  if (p.review) {
    s.need(28 + CODE);
    s.y += 28;
    s.code(p.review.url, M, s.y, CODE);
    s.link(p.review.url, M, s.y, CODE, CODE);
    const x = M + CODE + 16;
    const title = s.bold.wrap(p.review.text, BODY.size, W - M - x);
    const hint = s.regular.wrap(p.review.hint, BODY.size, W - M - x);
    const top = s.y + Math.max(0, (CODE - (title.length + hint.length) * BODY.line) / 2);
    const middle = s.lines(title, { x, top, ...BODY, face: s.bold });
    s.lines(hint, { x, top: middle, ...BODY, color: SOFT });
    s.link(p.review.url, x, middle, W - M - x, hint.length * BODY.line);
    s.y += CODE;
  }
}

function notes(s: Sheet, text: string) {
  const lines = s.regular.wrap(text, BODY.size, INNER);
  s.need(32 + 17 + Math.min(lines.length, 3) * BODY.line);
  s.y += 32;
  s.rule(s.y, RULE, 1);
  s.y += 17;
  for (const line of lines) {
    s.need(BODY.line);
    s.text(line, { x: M, top: s.y, ...BODY, color: SOFT });
    s.y += BODY.line;
  }
}

// Last, after everything about paying, two across.
async function photoGrid(s: Sheet, title: string, photos: Uint8Array[]): Promise<number> {
  const width = (INNER - 12) / 2;
  const shown: { pic: Picture; w: number; h: number }[] = [];
  const budget = { png: PNG_PIXEL_BUDGET };
  for (const b of photos) {
    const pic = await picture(s.doc, b, budget);
    if (!pic) continue;
    const scale = Math.min(width / pic.width, 330 / pic.height);
    shown.push({ pic, w: pic.width * scale, h: pic.height * scale });
  }
  for (let i = 0; i < shown.length; i += 2) {
    const row = shown.slice(i, i + 2);
    const height = Math.max(...row.map((r) => r.h));
    s.need(height + 12 + (i === 0 ? 54 : 0));
    if (i === 0) s.y = label(s, title, M, s.y + 32);
    row.forEach((r, n) => s.picture(r.pic, M + n * (width + 12), s.y, r.w, r.h));
    s.y += height + 12;
  }
  return photos.length - shown.length;
}

function footers(s: Sheet, p: Printable) {
  const pages = s.doc.getPages();
  pages.forEach((page, i) => {
    s.page = page;
    const top = H - M - 20;
    s.rule(top, RULE, 1);
    const at = { top: top + 6, ...SMALL, color: FAINT };
    s.text(p.footer.number, { x: M, ...at });
    if (pages.length > 1) s.text(`${i + 1} / ${pages.length}`, { x: W / 2, ...at, align: 'center' });
    s.text(p.footer.date, { x: W - M, ...at, align: 'right' });
  });
}
