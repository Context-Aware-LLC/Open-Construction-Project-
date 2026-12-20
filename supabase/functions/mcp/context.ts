// What every tool gets. The reading, pricing and writing helpers live in
// packages/client, shared with the web desk; this adds the tools' input pieces
// and paging.
import { z } from 'npm:zod@^4.3.6';

export {
  all,
  apply,
  dayAfter,
  dayStart,
  fromPg,
  local,
  money,
  moneyText,
  must,
  RANK,
  rateFor,
  Refusal as ToolError,
  today,
  when,
} from '../../../packages/client/src/index.ts';
export type { Company, Ctx, Level, Op, OpResult, Row } from '../../../packages/client/src/index.ts';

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
