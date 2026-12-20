// Phase 2's completion gate, end to end over HTTP: an outside agent signs in
// through OAuth, reads the schedule, creates a customer and job, records
// work, prepares an invoice and gets attention items; unauthorized actions
// are refused by the database; revoking a connection blocks the next call.
import { describe, expect, it } from 'vitest';
import { API, connect, MCP_URL, owner, publishable, rest } from './helpers.ts';

describe('signing in', () => {
  it('a stranger cannot make an account', async () => {
    const email = `stranger-${Date.now()}@example.test`;
    for (const [path, body] of [
      ['signup', { email, password: 'a-long-enough-password' }],
      ['otp', { email, create_user: true }],
    ] as const) {
      const res = await fetch(`${API}/auth/v1/${path}`, {
        method: 'POST',
        headers: { apikey: publishable, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      expect([path, res.status, (await res.json()).error_code]).toEqual([path, 422, 'signup_disabled']);
    }
  });

  it('an unsigned request gets the OAuth challenge that points at this server’s authorization server', async () => {
    const res = await fetch(MCP_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(401);
    const challenge = res.headers.get('www-authenticate')!;
    const metadataUrl = /resource_metadata="([^"]+)"/.exec(challenge)![1]!;
    const metadata = await (await fetch(metadataUrl)).json();
    expect(metadata.resource).toBe(MCP_URL);
    expect(metadata.authorization_servers).toEqual([`${API}/auth/v1`]);
    // MCP clients try these in order (spec 2025-06-18); the local stack only
    // answers the last, hosted Supabase the first.
    const candidates = [
      `${API}/.well-known/oauth-authorization-server/auth/v1`,
      `${API}/.well-known/openid-configuration/auth/v1`,
      `${API}/auth/v1/.well-known/openid-configuration`,
    ];
    let as: { registration_endpoint?: string } | null = null;
    for (const url of candidates) {
      const res = await fetch(url);
      if (res.ok && res.headers.get('content-type')?.includes('json')) {
        as = await res.json();
        break;
      }
    }
    expect(as?.registration_endpoint).toMatch(/oauth\/clients\/register$/);
  });
});

describe('the working day through an agent', () => {
  it('books, records work, drafts an invoice and hears about bookings', async () => {
    const o = await owner();
    const a = await connect(o, 'paperwork', 'Claude');

    const biz = await a.call('get_business');
    expect(biz).toMatchObject({ name: 'Test Co', time_zone: 'America/Los_Angeles', this_connection_level: 'paperwork' });

    // "Create a job for Henderson tomorrow at 9."
    const { customers } = await a.call('create_customers', { customers: [{ name: 'Henderson', phone: '555-0100' }] });
    const henderson = customers[0];
    const { jobs } = await a.call('create_jobs', { jobs: [{ name: 'Kitchen sink', customer_id: henderson.id, address: '12 Oak St', hourly_rate: 80 }] });
    const job = jobs[0];
    const tomorrow = new Date(Date.parse(`${biz.today}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const booked = await a.call('book_appointments', { appointments: [{ customer_id: henderson.id, job_id: job.id, date: tomorrow, time: '09:00' }] });
    expect(booked.appointments[0]).toMatchObject({ time: '09:00', half: 'morning', booked_by: 'agent', customer: { name: 'Henderson' } });
    const agenda = await a.call('get_agenda', { from: tomorrow });
    expect(agenda.appointments.map((x: { job: { name: string } }) => x.job.name)).toEqual(['Kitchen sink']);

    // A day's work: clocked in, a lunch break, clocked out; a part bought.
    await a.call('clock_in', { job_id: job.id, at: `${biz.today}T08:00` });
    expect((await a.refuse('clock_in', { job_id: job.id })).error).toBe('already_clocked_in');
    await a.call('start_break', { at: `${biz.today}T12:00` });
    await a.call('end_break', { at: `${biz.today}T12:30` });
    const out = await a.call('clock_out', { at: `${biz.today}T16:00` });
    expect(out).toMatchObject({ hours: 7.5, running: false, start: `${biz.today}T08:00:00-08:00` });
    await a.call('log_expenses', { expenses: [{ job_id: job.id, amount: 42.17, merchant: 'Bayside Builders Supply', description: 'P-trap' }] });

    const time = await a.call('get_time', {});
    expect(time.total_hours).toBe(7.5);

    // Invoice draft: 7.5 h × $80 + $42.17.
    const draft = await a.call('create_invoice_draft', { job_id: job.id, notes: 'Thanks!' });
    expect(draft).toMatchObject({ status: 'draft', number: null, subtotal: 642.17, total: 642.17, total_text: '$642.17' });
    expect(draft.lines.map((l: { type: string }) => l.type).sort()).toEqual(['expense', 'punch']);
    const summary = await a.call('get_money_summary');
    expect(summary.unbilled.total).toBe(0);

    // Issuing is the money level's: the tool isn't offered, and the
    // database refuses the same change made directly with this token.
    expect(await a.list()).not.toContain('issue_document');
    await expect(rest(a.token, `invoices?id=eq.${draft.id}`, { status: 'sent' }, 'PATCH')).rejects.toThrow(/permission_level/);

    // A customer books on the web: the heartbeat hears it.
    const first = await a.call('check_attention', { since: 0 });
    await rest(o.token, 'appointments', { company_id: o.companyId, customer_id: henderson.id, date: tomorrow, half: 'afternoon', source: 'web' });
    const next = await a.call('check_attention', { since: first.revision });
    expect(next.changed).toBe(true);
    expect(next.items[0]).toMatchObject({ kind: 'new_booking', priority: 'urgent' });
    await a.call('acknowledge_attention', { id: next.items[0].id });
    expect((await a.call('check_attention', { since: (await a.call('check_attention', { since: next.revision })).revision })).changed).toBe(false);

    // Everything above is on record against this connection, and undoable.
    const changes = await a.call('list_changes', { by: 'this_connection', limit: 200 });
    expect(changes.items.every((c: { by: string }) => c.by === 'agent: Claude')).toBe(true);
    const rename = await a.call('update_customer', { id: henderson.id, name: 'Hendersen' });
    expect(rename.name).toBe('Hendersen');
    const [edit] = (await a.call('list_changes', { record_id: henderson.id })).items;
    await a.call('undo_change', { change_id: edit.id });
    expect((await a.call('get_customer', { id: henderson.id })).name).toBe('Henderson');
  });
});

describe('levels and revoking', () => {
  it('each level sees only its tools', async () => {
    const o = await owner();
    const look = await (await connect(o, 'look')).list();
    const paperwork = await (await connect(o, 'paperwork')).list();
    const money = await (await connect(o, 'money')).list();
    expect(look).toContain('get_agenda');
    expect(look).toContain('get_document_pdf');
    expect(look).not.toContain('mark_delivered');
    expect(paperwork).toContain('mark_delivered');
    expect(look).not.toContain('create_customers');
    expect(paperwork).toContain('create_invoice_draft');
    expect(paperwork).not.toContain('issue_document');
    expect(money).toContain('issue_document');
    expect(look.length).toBeLessThan(paperwork.length);
    expect(paperwork.length).toBeLessThan(money.length);
  });

  it('a money agent issues, takes payment and voids; the lock holds after issue', async () => {
    const o = await owner();
    const a = await connect(o, 'money');
    const { customers } = await a.call('create_customers', { customers: [{ name: 'Ortiz' }] });
    const { jobs } = await a.call('create_jobs', { jobs: [{ name: 'Deck', customer_id: customers[0].id, hourly_rate: 60 }] });
    const { entries } = await a.call('record_time', { entries: [{ job_id: jobs[0].id, start: '2026-12-01T08:00', end: '2026-12-01T12:00' }] });
    const draft = await a.call('create_invoice_draft', { job_id: jobs[0].id, extra_lines: [{ description: 'Trip charge', amount: 25 }] });
    expect(draft.total).toBe(265);
    const issued = await a.call('issue_document', { kind: 'invoice', id: draft.id });
    expect(issued).toMatchObject({ status: 'issued', number: '001' });
    expect((await a.refuse('update_time', { id: entries[0].id, end: '2026-12-01T13:00' })).error).toBe('billing_locked');
    expect((await a.refuse('delete_records', { kind: 'invoice_draft', ids: [draft.id] })).error).toBe('document_locked');
    expect((await a.call('record_payment', { kind: 'invoice', id: draft.id, paid: true })).status).toBe('paid');
    expect((await a.refuse('void_document', { kind: 'invoice', id: draft.id })).error).toBe('invalid_transition');
    await a.call('record_payment', { kind: 'invoice', id: draft.id, paid: false });
    expect((await a.call('void_document', { kind: 'invoice', id: draft.id })).status).toBe('void');
    expect((await a.call('get_time', { from: '2026-12-01' })).items[0].billing).toBe('unbilled');
  });

  it('revoking blocks the very next call', async () => {
    const o = await owner();
    const a = await connect(o, 'look');
    await a.call('get_business');
    await rest(o.token, 'rpc/revoke_agent', { p_connection: a.connectionId });
    const res = await a.raw({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('not_connected');
    // And the token itself reads nothing from the database any more.
    expect(await rest(a.token, `customers?company_id=eq.${o.companyId}`)).toEqual([]);
  });

  it('an agent connected to one business sees nothing of another', async () => {
    const mine = await owner('Mine');
    const theirs = await owner('Theirs');
    await rest(theirs.token, 'customers', { company_id: theirs.companyId, name: 'Secret client' });
    const a = await connect(mine, 'money');
    expect((await a.call('search_customers', {})).items).toEqual([]);
    await expect(rest(a.token, 'rpc/apply_changes', { p_company: theirs.companyId, p_ops: [{ op: 'insert', table: 'customers', rows: [{ name: 'x' }] }] })).rejects.toThrow(
      /row-level security/
    );
  });
});
