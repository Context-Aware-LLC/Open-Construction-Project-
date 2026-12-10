// What every tool gets: the caller's database client (their token, so the
// policies and the billing lock judge every request), the company, the level
// this connection holds, and helpers for times, money, paging and errors.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { z } from 'npm:zod@^4.3.6';
import { addDays, formatMoney, fromZoned, localDateKey, roundMoney, zonedIso } from '../../../packages/domain/src/index.ts';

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
  db: SupabaseClient;
  company: Company;
  // The person the agent acts for; their punches are "my time".
  userId: string;
  now: Date;
}

// A refusal the agent can act on: a short code, what happened, what to do.
export class ToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly hint?: string
  ) {
    super(message);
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
export function fromPg(e: PgError): ToolError {
  const msg = e.message ?? 'error';
  if (/row-level security/.test(msg) || e.code === '42501') {
    if (msg === 'permission_level' || msg === 'not_allowed') return new ToolError(msg, e.details ?? msg, e.hint ?? undefined);
    return new ToolError('permission_level', 'This connection’s level doesn’t allow that change.', 'The owner can raise the level by reconnecting the agent.');
  }
  if (e.code === '23503') {
    const table = /from table "(\w+)"/.exec(e.details ?? '')?.[1] ?? /table "(\w+)"/.exec(msg)?.[1];
    return new ToolError('in_use', `Other records still point at this one${table ? ` (${table.replace(/_/g, ' ')})` : ''}.`, 'Remove or move those first.');
  }
  if (e.code === '23505') return new ToolError('duplicate', e.details ?? msg);
  if (e.code === '23514') return new ToolError('invalid', `A value is out of range: ${/constraint "(\w+)"/.exec(msg)?.[1] ?? msg}.`);
  if (e.code === '22P02' || e.code === '22007' || e.code === '22008') return new ToolError('invalid', msg);
  if (/^[a-z_]+$/.test(msg)) return new ToolError(msg, e.details ?? msg, e.hint ?? undefined);
  return new ToolError('database', [msg, e.details].filter(Boolean).join(' — '), e.hint ?? undefined);
}

// Unwraps a supabase-js result, throwing a ToolError on failure.
export async function must<T>(q: PromiseLike<{ data: T | null; error: PgError | null }>): Promise<T> {
  const { data, error } = await q;
  if (error) throw fromPg(error);
  return data as T;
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

// ---------------------------------------------------------------------------
// Times: agents speak the company's wall clock.

export function local(ctx: Ctx, value: unknown): string | null {
  return zonedIso(value, ctx.company.time_zone);
}

export function today(ctx: Ctx): string {
  return localDateKey(ctx.now, ctx.company.time_zone)!;
}

// A time the agent wrote, or now when it wrote none.
export function when(ctx: Ctx, text: string | undefined, field = 'time'): Date {
  if (!text) return ctx.now;
  const d = fromZoned(text, ctx.company.time_zone);
  if (!d) throw new ToolError('invalid', `${field} "${text}" isn’t a time. Use 2026-12-10T08:30 (company time) or an ISO time with an offset.`);
  return d;
}

// The instant a company-local calendar day starts.
export function dayStart(ctx: Ctx, date: string): Date {
  const d = fromZoned(date, ctx.company.time_zone);
  if (!d) throw new ToolError('invalid', `"${date}" isn’t a date. Use YYYY-MM-DD.`);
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

// ---------------------------------------------------------------------------
// Input pieces shared by many tools

export const id = (what: string) => z.string().uuid().describe(`The ${what}'s id.`);
export const date = (what: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe(`${what}, YYYY-MM-DD in company time.`);
export const time = (what: string) =>
  z.string().min(10).describe(`${what}: 2026-12-10T08:30 in company time, or an ISO time with an offset.`);
export const page = {
  limit: z.number().int().min(1).max(200).optional().describe('At most this many results (default 50).'),
  cursor: z.string().optional().describe('next_cursor from the previous page.'),
};

export function range(args: { limit?: number; cursor?: string }): { from: number; to: number; limit: number } {
  const limit = args.limit ?? 50;
  const from = args.cursor ? Number.parseInt(args.cursor, 10) || 0 : 0;
  return { from, to: from + limit - 1, limit };
}

export function paged<T>(items: T[], r: { from: number; limit: number }): { items: T[]; next_cursor: string | null } {
  return { items, next_cursor: items.length === r.limit ? String(r.from + r.limit) : null };
}

// Search text safe inside a PostgREST or() filter.
export function like(text: string): string {
  return `%${text.replace(/[%_,()*\\]/g, ' ').trim()}%`;
}
