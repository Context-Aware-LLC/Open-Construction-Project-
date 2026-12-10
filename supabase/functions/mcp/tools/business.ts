// The business itself, the attention list, and the history of changes.
import { z } from 'npm:zod@^4.3.6';
import { local, must, page, paged, range, today, type Row } from '../context.ts';
import { tool } from '../tool.ts';

export const businessTools = [
  tool({
    name: 'get_business',
    level: 'look',
    kind: 'read',
    title: 'Business details',
    description:
      'The business this connection works for: name, contact details, currency, time zone, default hourly rate, tax, payment terms and methods, work categories, today’s date in company time, and the level this connection holds (look, paperwork or money). Call it first in a conversation.',
    input: {},
    async run(_args, ctx) {
      const c = await must<Row>(ctx.db.from('companies').select('*').eq('id', ctx.company.company_id).single());
      const categories = await must<Row[]>(
        ctx.db.from('work_categories').select('id, label').eq('company_id', ctx.company.company_id).eq('archived', false).order('label')
      );
      return {
        name: c.name,
        phone: c.phone,
        email: c.email,
        address: c.address,
        license_number: c.license_number,
        currency: c.currency,
        time_zone: c.time_zone,
        default_hourly_rate: c.default_hourly_rate == null ? null : Number(c.default_hourly_rate),
        tax: c.tax_rate ? { label: c.tax_label ?? 'Tax', rate_percent: Number(c.tax_rate) } : null,
        payment_terms_days: c.payment_terms_days,
        payment_methods: c.payment_methods,
        work_categories: categories,
        today: today(ctx),
        now: local(ctx, ctx.now),
        this_connection_level: ctx.company.level,
      };
    },
  }),

  tool({
    name: 'check_attention',
    level: 'look',
    kind: 'read',
    title: 'Anything new?',
    description:
      'The heartbeat check. Pass the revision from your last check (0 the first time). When nothing changed it returns {changed:false} and costs almost nothing; otherwise it returns the items that changed. Urgent items (a customer’s new booking, an automatic clock-out to confirm) go to the owner’s phone if no agent acknowledges them within minutes, so tell the owner and then call acknowledge_attention.',
    input: { since: z.number().int().min(0).optional().describe('The revision your last check returned; 0 or omitted the first time.') },
    async run({ since }, ctx) {
      const r = await must<{ revision: number; changed: boolean; items?: Row[] }>(
        ctx.db.rpc('attention_changes', { p_company: ctx.company.company_id, p_since: since ?? 0 })
      );
      if (!r.changed) return r;
      return { revision: r.revision, changed: true, items: (r.items ?? []).map((i) => item(ctx, i)) };
    },
  }),

  tool({
    name: 'list_attention',
    level: 'look',
    kind: 'read',
    title: 'Open attention items',
    description: 'Everything on the attention list that isn’t resolved yet, urgent first.',
    input: { ...page },
    async run(args, ctx) {
      const r = range(args);
      const rows = await must<Row[]>(
        ctx.db
          .from('attention_items')
          .select('*')
          .eq('company_id', ctx.company.company_id)
          .is('resolved_at', null)
          .order('priority', { ascending: false })
          .order('created_at')
          .range(r.from, r.to)
      );
      return paged(rows.map((i) => item(ctx, i)), r);
    },
  }),

  tool({
    name: 'acknowledge_attention',
    level: 'look',
    kind: 'write',
    title: 'Acknowledge an attention item',
    description:
      'Say the owner has been told about an item, which stops the phone notification. Set resolved to true when nothing is left to do about it (for an automatic clock-out: the owner confirmed the time).',
    input: {
      id: z.string().uuid().describe('The attention item’s id.'),
      resolved: z.boolean().optional().describe('Also close the item.'),
    },
    async run({ id, resolved }, ctx) {
      await must(ctx.db.rpc('acknowledge_attention', { p_item: id, p_resolve: resolved ?? false }));
      return { acknowledged: id, resolved: resolved ?? false };
    },
  }),

  tool({
    name: 'list_changes',
    level: 'look',
    kind: 'read',
    title: 'Recent changes',
    description:
      'The change history, newest first: who changed what (an agent, the app, an import), the fields that changed, and whether it was undone. Use it to find a mistake, then undo_change. By default shows changes made by agents.',
    input: {
      by: z.enum(['agents', 'this_connection', 'everyone']).optional().describe('Whose changes (default agents).'),
      record_id: z.string().uuid().optional().describe('Only changes to this record.'),
      ...page,
    },
    async run(args, ctx) {
      const r = range(args);
      let q = ctx.db
        .from('audit_events')
        .select('id, at, source, connection_id, table_name, record_id, action, before, after, undone_by, txid')
        .eq('company_id', ctx.company.company_id)
        .order('id', { ascending: false })
        .range(r.from, r.to);
      const by = args.by ?? 'agents';
      if (by === 'agents') q = q.eq('source', 'agent');
      if (by === 'this_connection') q = ctx.company.connection_id ? q.eq('connection_id', ctx.company.connection_id) : q.eq('source', 'app');
      if (args.record_id) q = q.eq('record_id', args.record_id);
      const events = await must<Row[]>(q);
      const conns = await must<Row[]>(ctx.db.from('agent_connections').select('id, client_name').eq('company_id', ctx.company.company_id));
      const names = new Map(conns.map((c) => [c.id, c.client_name]));
      return paged(
        events.map((e) => ({
          id: e.id,
          at: local(ctx, e.at),
          by: e.source === 'agent' ? `agent: ${names.get(e.connection_id) ?? 'unknown'}` : e.source,
          record: `${e.table_name}/${e.record_id}`,
          action: e.action,
          changes: diff(e),
          undone: e.undone_by != null,
          request: e.txid,
        })),
        r
      );
    },
  }),

  tool({
    name: 'undo_change',
    level: 'paperwork',
    kind: 'write',
    title: 'Undo a change',
    description:
      'Reverse a change from list_changes, together with everything else the same request did (a draft and its lines, a batch of imports). Refused when the record changed again since (undo the later change first), and when the billing lock forbids it: an issued invoice can’t return to draft (void it), a paid one can be marked unpaid. Reversing a creation is a delete, which needs the money level.',
    input: { change_id: z.number().int().describe('The id from list_changes.') },
    async run({ change_id }, ctx) {
      return must(ctx.db.rpc('undo_change', { p_event: change_id }));
    },
  }),
];

function item(ctx: Parameters<typeof local>[0], i: Row) {
  return {
    id: i.id,
    kind: i.kind,
    priority: i.priority,
    title: i.title,
    body: i.body,
    about: i.subject_table ? { table: i.subject_table, id: i.subject_id } : null,
    created: local(ctx, i.created_at),
    phone_at: i.priority === 'urgent' ? local(ctx, i.due_at) : null,
    acknowledged: local(ctx, i.acknowledged_at),
    resolved: local(ctx, i.resolved_at),
    revision: i.revision,
  };
}

function diff(e: Row): Record<string, { from: unknown; to: unknown }> | Row | null {
  if (e.action === 'insert') return strip(e.after);
  if (e.action === 'delete') return strip(e.before);
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of Object.keys(e.after ?? {})) {
    if (k === 'updated_at') continue;
    if (JSON.stringify(e.after[k]) !== JSON.stringify(e.before?.[k])) out[k] = { from: e.before?.[k], to: e.after[k] };
  }
  return out;
}

function strip(row: Row | null): Row | null {
  if (!row) return null;
  const { company_id: _c, created_at: _a, updated_at: _u, created_by: _b, ...rest } = row;
  return rest;
}
