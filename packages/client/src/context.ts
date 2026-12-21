// What every call gets: the caller's database client (their token, so the
// policies and the billing lock judge every request), the company, the level
// this session holds, and helpers for times, money, paging and errors.
import { addDays, formatMoney, fromZoned, localDateKey, roundMoney, zonedIso } from '../../domain/src/index.ts';

// The part of a supabase-js client used here. Deno and the browser load the
// library from different places, so this package names neither.
export interface Db {
  from(table: string): any;
  rpc(fn: string, args?: Record<string, unknown>): any;
  storage?: { from(bucket: string): { download(path: string): Promise<{ data: Blob | null; error: { message?: string } | null }> } };
  functions: { invoke(name: string, options: { body: Record<string, unknown> }): Promise<{ data: any; error: any; response?: Response }> };
}

export type Level = 'look' | 'paperwork' | 'money';
export const RANK: Record<Level, number> = { look: 1, paperwork: 2, money: 3 };

export interface Company {
  company_id: string;
  name: string;
  currency: string;
  time_zone: string;
  level: Level;
  connection_id: string | null;
}

export interface Ctx {
  db: Db;
  company: Company;
  // The person signed in, or the one the agent acts for; their punches are "my time".
  userId: string;
  now: Date;
  // Where the server is reached from outside, when it matters (the agent's
  // server hands out links).
  origin?: string;
  // The server the session belongs to, for the few calls made outside the
  // database client (ending an agent's sign-in).
  server?: { url: string; key: string; token(): Promise<string | null> };
}

// A refusal the caller can act on: a short code, what happened, what to do.
export class Refusal extends Error {
  readonly code: string;
  readonly hint?: string;
  // The database's or API's own code, when it has one.
  readonly pgCode?: string;
  constructor(code: string, message: string, hint?: string, pgCode?: string) {
    super(message);
    this.code = code;
    this.hint = hint;
    this.pgCode = pgCode;
  }
}

interface PgError {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
}

// Database refusals arrive as Postgres errors. Our own triggers raise a code
// as the message with the explanation in detail; the rest are translated.
export function fromPg(e: PgError): Refusal {
  const msg = e.message ?? 'error';
  if (/row-level security/.test(msg) || e.code === '42501') {
    if (msg === 'permission_level' || msg === 'not_allowed') return new Refusal(msg, e.details ?? msg, e.hint ?? undefined);
    return new Refusal('permission_level', 'This connection’s level doesn’t allow that change.', 'The owner can raise the level by reconnecting the agent.');
  }
  if (e.code === '23503') {
    const table = /from table "(\w+)"/.exec(e.details ?? '')?.[1] ?? /table "(\w+)"/.exec(msg)?.[1];
    return new Refusal('in_use', `Other records still point at this one${table ? ` (${table.replace(/_/g, ' ')})` : ''}.`, 'Remove or move those first.');
  }
  if (e.code === '23505') return new Refusal('duplicate', e.details ?? msg);
  if (e.code === '23514') return new Refusal('invalid', `A value is out of range: ${/constraint "(\w+)"/.exec(msg)?.[1] ?? msg}.`);
  if (e.code === '22P02' || e.code === '22007' || e.code === '22008') return new Refusal('invalid', msg);
  if (/^[a-z_]+$/.test(msg)) return new Refusal(msg, e.details ?? msg, e.hint ?? undefined);
  return new Refusal('database', [msg, e.details].filter(Boolean).join(' — '), e.hint ?? undefined, e.code);
}

// Unwraps a supabase-js result, throwing a Refusal on failure.
export async function must<T>(q: PromiseLike<{ data: T | null; error: PgError | null }>): Promise<T> {
  const { data, error } = await q;
  if (error) throw fromPg(error);
  return data as T;
}

const PAGE = 1000;

// Every row of a query, however many: the API returns at most 1,000 at once.
// `page` builds the query for one range; order it by something unique last,
// or rows shift between pages.
export async function all<T = Row>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const batch = await must<T[]>(page(rows.length, rows.length + PAGE - 1) as PromiseLike<{ data: T[] | null; error: PgError | null }>);
    rows.push(...batch);
    if (batch.length < PAGE) return rows;
  }
}

// One transaction of inserts, updates and deletes; see apply_changes.
export type Op =
  | { op: 'insert'; table: string; rows: Record<string, unknown>[]; if_absent?: boolean }
  | { op: 'update'; table: string; id: string; set: Record<string, unknown> }
  | { op: 'delete'; table: string; ids: string[] };
export type OpResult = { op: string; table: string; rows?: Row[]; row?: Row; deleted?: number };
export type Row = Record<string, any>;

export async function apply(ctx: Ctx, ops: Op[]): Promise<OpResult[]> {
  return must(ctx.db.rpc('apply_changes', { p_company: ctx.company.company_id, p_ops: ops }));
}

// A new record's id. Browsers leave randomUUID out on a page served over plain
// http, which is how an owner's own copy may run on their network.
export function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

// ---------------------------------------------------------------------------
// Times: people and agents speak the company's wall clock.

export function local(ctx: Ctx, value: unknown): string | null {
  return zonedIso(value, ctx.company.time_zone);
}

export function today(ctx: Ctx): string {
  return localDateKey(ctx.now, ctx.company.time_zone)!;
}

// A time someone wrote, or now when they wrote none.
export function when(ctx: Ctx, text: string | undefined, field = 'time'): Date {
  if (!text) return ctx.now;
  const d = fromZoned(text, ctx.company.time_zone);
  if (!d) throw new Refusal('invalid', `${field} "${text}" isn’t a time. Use 2026-12-10T08:30 (company time) or an ISO time with an offset.`);
  return d;
}

// The instant a company-local calendar day starts.
export function dayStart(ctx: Ctx, date: string): Date {
  const d = fromZoned(date, ctx.company.time_zone);
  if (!d) throw new Refusal('invalid', `"${date}" isn’t a date. Use YYYY-MM-DD.`);
  return d;
}

export function dayAfter(date: string): string {
  return addDays(date, 1);
}

// ---------------------------------------------------------------------------
// Money

export function money(ctx: Ctx, amount: number | string | null | undefined): number {
  return roundMoney(Number(amount ?? 0), ctx.company.currency);
}

export function moneyText(ctx: Ctx, amount: number | string | null | undefined): string {
  return formatMoney(Number(amount ?? 0), ctx.company.currency);
}

// The rate a job bills at: its own, else the customer's, else the company's.
export function rateFor(job: Row | null | undefined, customer: Row | null | undefined, companyDefault: unknown): number | null {
  for (const v of [job?.hourly_rate, customer?.hourly_rate, companyDefault]) {
    if (v != null && v !== '') return Number(v);
  }
  return null;
}

// Search text safe inside a PostgREST or() filter. For one part already split
// on punctuation; user search text goes through matching().
export function like(text: string): string {
  return `%${text.replace(/[%_,()*\\]/g, ' ').trim()}%`;
}

// Narrows a query to rows where each part of the text is in one of the
// columns. Punctuation splits the text instead of being searched for, so
// "Smith, (Jr)" finds "Smith, (Jr) 100%" and nothing in it can change the
// filter. Parts are ANDed: repeated or() filters all have to hold.
export function matching<Q extends { or(filter: string): Q }>(q: Q, text: string | undefined, columns: string[]): Q {
  for (const part of (text ?? '').split(/[,()%_*\\]+/)) {
    const t = like(part);
    if (t !== '%%') q = q.or(columns.map((c) => `${c}.ilike.${t}`).join(','));
  }
  return q;
}
