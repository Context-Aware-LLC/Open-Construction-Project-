// The change history as people think of it: one entry per request, because
// that is what undo reverses.
import { toDate } from '../../domain/src/index.ts';
import { all, must, type Ctx, type Row } from './context.ts';

export interface Change {
  eventId: number;
  table: string;
  recordId: string;
  action: 'insert' | 'update' | 'delete';
  // The record's own name, else when it happened, else ''.
  label: string;
  fields: Record<string, { from: unknown; to: unknown }>;
}

export interface ChangeRequest {
  request: number;
  // Undoing this event undoes the whole request.
  undoId: number;
  at: string;
  by: string;
  // The agent connection behind `by`; null for the app, an import or the server.
  byId: string | null;
  undone: boolean;
  changes: Change[];
}

// A record without the columns every record has.
export function ownFields(row: Row): Row {
  const { company_id: _c, created_at: _a, updated_at: _u, created_by: _b, ...rest } = row;
  return rest;
}

export function fieldChanges(before: Row | null, after: Row | null): Record<string, { from: unknown; to: unknown }> {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of Object.keys(after ?? {})) {
    if (k === 'updated_at') continue;
    if (JSON.stringify(after![k]) !== JSON.stringify(before?.[k])) out[k] = { from: before?.[k], to: after![k] };
  }
  return out;
}

function changedFields(e: Row): Change['fields'] {
  if (e.action === 'update') return fieldChanges(e.before, e.after);
  const made = e.action === 'insert';
  return Object.fromEntries(
    Object.entries(ownFields((made ? e.after : e.before) ?? {}))
      .filter(([, v]) => v != null)
      .map(([k, v]) => [k, made ? { from: null, to: v } : { from: v, to: null }])
  );
}

function labelFor(ctx: Ctx, row: Row): string {
  for (const k of ['name', 'text', 'title', 'merchant', 'description']) {
    if (typeof row[k] === 'string' && row[k].trim()) return row[k].trim();
  }
  if (row.date) return [row.date, row.time ? String(row.time).slice(0, 5) : row.half].filter(Boolean).join(' ');
  const at = toDate(row.start_at ?? row.at ?? row.spent_at);
  if (!at) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone: ctx.company.time_zone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(at);
}

const SOURCES: Record<string, string> = { app: 'The app', import: 'An import', system: 'The server' };

// Requests between two instants (`to` not included), newest first.
export async function changeRequests(ctx: Ctx, opts: { from: Date; to: Date; agentsOnly: boolean; by?: string }): Promise<ChangeRequest[]> {
  const [events, connections] = await Promise.all([
    all((start, end) => {
      let q = ctx.db
        .from('audit_events')
        .select('id, at, source, connection_id, table_name, record_id, action, before, after, undone_by, txid')
        .eq('company_id', ctx.company.company_id)
        .gte('at', opts.from.toISOString())
        .lt('at', opts.to.toISOString());
      if (opts.agentsOnly) q = q.eq('source', 'agent');
      // An agent connection id, or 'app' for the owner's own; a disconnected agent keeps its id.
      if (opts.by === 'app') q = q.eq('source', 'app');
      else if (opts.by) q = q.eq('source', 'agent').eq('connection_id', opts.by);
      return q.order('id', { ascending: false }).range(start, end);
    }),
    must<Row[]>(ctx.db.from('agent_connections').select('id, client_name').eq('company_id', ctx.company.company_id)),
  ]);
  const names = new Map(connections.map((c) => [c.id, c.client_name]));
  const requests = new Map<number, ChangeRequest>();
  for (const e of events) {
    // Events from before undo existed have no transaction; each stands alone.
    const request = e.txid ?? -e.id;
    let r = requests.get(request);
    if (!r) {
      r = {
        request,
        undoId: e.id,
        at: e.at,
        by: e.source === 'agent' ? names.get(e.connection_id) || 'An agent' : (SOURCES[e.source] ?? e.source),
        byId: e.source === 'agent' ? e.connection_id : null,
        undone: e.undone_by != null,
        changes: [],
      };
      requests.set(request, r);
    }
    // Events arrive newest first; show a request's changes in the order made.
    r.changes.unshift({
      eventId: e.id,
      table: e.table_name,
      recordId: e.record_id,
      action: e.action,
      label: labelFor(ctx, e.after ?? e.before ?? {}),
      fields: changedFields(e),
    });
  }
  return [...requests.values()];
}

// Everyone who can have made a change: every agent connection, revoked ones
// too, and the app.
export async function changeSources(ctx: Ctx): Promise<{ id: string; name: string }[]> {
  const connections = await must<Row[]>(
    ctx.db.from('agent_connections').select('id, client_name').eq('company_id', ctx.company.company_id).order('created_at', { ascending: true })
  );
  return [...connections.map((c) => ({ id: c.id as string, name: (c.client_name as string) || 'An agent' })), { id: 'app', name: SOURCES.app! }];
}

export async function undo(ctx: Ctx, undoId: number): Promise<void> {
  await must(ctx.db.rpc('undo_change', { p_event: undoId }));
}
