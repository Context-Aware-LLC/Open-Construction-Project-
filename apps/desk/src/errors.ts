// What went wrong, in words the owner can act on. Refusals from the database
// already explain themselves; the rest are translated here.
import { Refusal } from '@open-construction/client';

// A table, column or function the desk expects isn't there: the page is newer
// than the server.
const MISSING = new Set(['42703', '42P01', '42883', 'PGRST200', 'PGRST202', 'PGRST204', 'PGRST205']);
const UNREACHABLE = /failed to fetch|fetch failed|networkerror|load failed/i;

export function explain(err: unknown): { message: string; hint?: string } {
  const e = (err ?? {}) as { code?: string; message?: string; hint?: string; pgCode?: string };
  const message = e.message || String(err);
  if (MISSING.has(e.pgCode ?? e.code ?? '')) {
    return { message: 'This server needs an update. Ask your agent to run the Open Construction installer again.' };
  }
  if (UNREACHABLE.test(message)) return { message: 'Can’t reach your server. Check the connection and try again.' };
  if (e.code === 'no_rate') return { message, hint: 'Set a rate on the job first.' };
  return err instanceof Refusal && err.hint ? { message, hint: err.hint } : { message };
}

export function isUnreachable(err: unknown): boolean {
  return UNREACHABLE.test((err as Error)?.message ?? '');
}
