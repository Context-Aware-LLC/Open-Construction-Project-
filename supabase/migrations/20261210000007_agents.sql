-- The agent interface's database side: connecting an agent with a level the
-- owner picks, the auto clock-out notice, the phone safety net and undo.

-- ---------------------------------------------------------------------------
-- Connecting and revoking agents
-- ---------------------------------------------------------------------------

-- Called by the consent page, signed in as the owner, before it approves the
-- OAuth request. Reconnecting the same agent replaces its level and lifts a
-- revocation. An agent can never call it: its tokens carry a client_id.
create or replace function public.connect_agent(p_company uuid, p_client_id text, p_client_name text, p_level text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  conn uuid;
begin
  if auth.uid() is null or private.client_id() is not null then
    raise exception 'not_allowed'
      using detail = 'Only the owner, signed in directly, can connect an agent. An agent can never set its own level.',
            errcode = '42501';
  end if;
  if p_level is null or p_level not in ('look', 'paperwork', 'money') then
    raise exception 'bad_level' using detail = 'Choose look, paperwork or money.', errcode = 'P0001';
  end if;
  insert into public.agent_connections (company_id, user_id, client_id, client_name, level)
  values (p_company, auth.uid(), p_client_id, left(p_client_name, 200), p_level)
  on conflict (company_id, user_id, client_id) do update
     set level = excluded.level, client_name = excluded.client_name, revoked_at = null
  returning id into conn;
  return conn;
end;
$$;

-- Takes effect on the agent's next request: every policy reads the
-- connection row. Returns the OAuth client id so the caller can also revoke
-- the sign-in grant, which stops the agent refreshing its token.
create or replace function public.revoke_agent(p_connection uuid)
returns text
language plpgsql
set search_path = ''
as $$
declare
  cli text;
begin
  if auth.uid() is null or private.client_id() is not null then
    raise exception 'not_allowed' using detail = 'Only the owner, signed in directly, can disconnect an agent.', errcode = '42501';
  end if;
  update public.agent_connections set revoked_at = coalesce(revoked_at, now())
   where id = p_connection
   returning client_id into cli;
  if cli is null then
    raise exception 'not_found' using detail = 'No such connection, or no access to it.', errcode = 'P0001';
  end if;
  return cli;
end;
$$;

-- What the calling session can reach: one row per company with its level.
-- The MCP server reads this once per request to decide which tools exist.
create or replace function public.agent_context()
returns jsonb
language sql stable
set search_path = ''
as $$
  select jsonb_build_object(
    'user_id', auth.uid(),
    'client_id', private.client_id(),
    'companies', coalesce(jsonb_agg(jsonb_build_object(
        'company_id', c.id, 'name', c.name, 'currency', c.currency, 'time_zone', c.time_zone,
        'level', private.access_level(c.id),
        'connection_id', (select a.id from public.agent_connections a
                           where a.company_id = c.id and a.user_id = auth.uid()
                             and a.client_id = private.client_id() and a.revoked_at is null)
      ) order by (select a.created_at from public.agent_connections a
                   where a.company_id = c.id and a.user_id = auth.uid() and a.client_id = private.client_id()) desc nulls last,
                 c.created_at), '[]'::jsonb))
    from public.companies c
   where private.access_level(c.id) <> 'none'
$$;

revoke execute on function public.connect_agent(uuid, text, text, text) from public, anon;
revoke execute on function public.revoke_agent(uuid) from public, anon;
revoke execute on function public.agent_context() from public, anon;
grant execute on function public.connect_agent(uuid, text, text, text) to authenticated;
grant execute on function public.revoke_agent(uuid) to authenticated;
grant execute on function public.agent_context() to authenticated;

-- ---------------------------------------------------------------------------
-- Attention: deadlines, the auto clock-out notice, resolving
-- ---------------------------------------------------------------------------

-- How a punch was closed. The phone sets 'auto' when the geofence clocked the
-- user out; that guess is worth a confirmation.
alter table public.punches add column end_source text
  check (end_source in ('auto', 'manual', 'agent', 'import'));

alter table public.attention_items add column phone_pings integer not null default 0;

-- An item's revision moves when it changes in a way an agent should hear
-- about. Phone-delivery bookkeeping isn't such a change.
create or replace function private.attention_bump() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
     and (to_jsonb(new) - '{phone_notified_at,phone_pings,updated_at,revision}'::text[])
       = (to_jsonb(old) - '{phone_notified_at,phone_pings,updated_at,revision}'::text[]) then
    return new;
  end if;
  update public.companies set attention_revision = attention_revision + 1
   where id = new.company_id
   returning attention_revision into new.revision;
  return new;
end;
$$;

-- A customer's booking: an agent has two minutes to tell the owner before the
-- phone does.
create or replace function private.attention_on_booking() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  who text;
begin
  if new.source <> 'web' or coalesce(current_setting('app.import', true), '') = 'on' then
    return null;
  end if;
  select c.name into who from public.customers c where c.id = new.customer_id;
  insert into public.attention_items (company_id, kind, subject_table, subject_id, priority, title, due_at)
  values (new.company_id, 'new_booking', 'appointments', new.id, 'urgent',
          format('New booking: %s on %s (%s)', coalesce(who, 'a customer'), new.date, coalesce(new.time::text, new.half)),
          now() + interval '2 minutes');
  return null;
end;
$$;

-- An automatic clock-out asks for confirmation; ten minutes before the phone
-- asks instead. Fixing the time or confirming it resolves the item.
create or replace function private.attention_on_clock_out() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  job_name text;
  tz text;
begin
  if coalesce(current_setting('app.import', true), '') = 'on' then
    return null;
  end if;
  if new.end_at is not null and new.end_source = 'auto'
     and (tg_op = 'INSERT' or old.end_at is null or old.end_source is distinct from 'auto') then
    select j.name, c.time_zone into job_name, tz
      from public.jobs j join public.companies c on c.id = j.company_id
     where j.id = new.job_id;
    insert into public.attention_items (company_id, kind, subject_table, subject_id, priority, title, body, due_at)
    values (new.company_id, 'confirm_clock_out', 'punches', new.id, 'urgent',
            format('Clocked out automatically from %s at %s', coalesce(job_name, 'a job'),
                   to_char(new.end_at at time zone tz, 'FMHH12:MI AM')),
            'Ask whether that is when work ended. Fix the time on the punch if not, then resolve this item.',
            now() + interval '10 minutes');
  elsif tg_op = 'UPDATE'
        and (new.end_at is distinct from old.end_at or new.end_source is distinct from old.end_source) then
    update public.attention_items
       set resolved_at = now()
     where company_id = new.company_id and subject_table = 'punches' and subject_id = new.id
       and kind = 'confirm_clock_out' and resolved_at is null;
  end if;
  return null;
end;
$$;
create trigger punches_attention after insert or update on public.punches
  for each row execute function private.attention_on_clock_out();

-- Acknowledging says "the owner has been told" and stops the phone. Resolving
-- also says "nothing left to do". Any level may do both.
drop function public.acknowledge_attention(uuid);
create or replace function public.acknowledge_attention(p_item uuid, p_resolve boolean default false) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  cid uuid;
  conn uuid;
begin
  select i.company_id into cid from public.attention_items i where i.id = p_item;
  if cid is null or private.access_level(cid) = 'none' then
    raise exception 'not_found' using detail = 'No such attention item, or no access to it.', errcode = 'P0001';
  end if;
  select c.id into conn from public.agent_connections c
   where c.company_id = cid and c.user_id = auth.uid() and c.client_id = private.client_id();
  update public.attention_items
     set acknowledged_at = coalesce(acknowledged_at, now()),
         acknowledged_by_connection = coalesce(acknowledged_by_connection, conn),
         resolved_at = case when p_resolve then coalesce(resolved_at, now()) else resolved_at end
   where id = p_item;
end;
$$;
revoke execute on function public.acknowledge_attention(uuid, boolean) from public, anon;
grant execute on function public.acknowledge_attention(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- Phone safety net
-- ---------------------------------------------------------------------------
-- Urgent items nobody acknowledged by their deadline ping the owner's phones
-- through the notification relay: a content-free "you have N items", sent
-- with the device's relay id and secret. The phone then reads the items from
-- this server. Repeats every 15 minutes, three pings at most per item.

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

-- Server settings only the service role and migrations touch.
create table private.settings (
  key text primary key,
  value text not null
);
revoke all on private.settings from public, anon, authenticated;

create or replace function private.ping_phones() returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  relay text;
  co record;
  dev record;
  sent integer := 0;
begin
  select s.value into relay from private.settings s where s.key = 'relay_url';
  if relay is null or relay = '' then
    return 0;
  end if;
  for co in
    select i.company_id, array_agg(i.id) as items, count(*) as n
      from public.attention_items i
     where i.priority = 'urgent' and i.acknowledged_at is null and i.resolved_at is null
       and coalesce(i.due_at, i.created_at) <= now()
       and (i.expires_at is null or i.expires_at > now())
       and i.phone_pings < 3
       and (i.phone_notified_at is null or i.phone_notified_at <= now() - interval '15 minutes')
     group by i.company_id
  loop
    for dev in
      select d.id, d.relay_device_id, d.relay_secret from public.devices d
       where d.company_id = co.company_id and d.revoked_at is null
         and d.relay_device_id is not null and d.relay_secret is not null
    loop
      perform net.http_post(
        url := rtrim(relay, '/') || '/v1/ping',
        body := jsonb_build_object('device_id', dev.relay_device_id, 'secret', dev.relay_secret, 'count', co.n),
        headers := '{"Content-Type": "application/json"}'::jsonb,
        timeout_milliseconds := 5000
      );
      update public.devices set last_ping_at = now() where id = dev.id;
      sent := sent + 1;
    end loop;
    update public.attention_items
       set phone_notified_at = now(), phone_pings = phone_pings + 1
     where id = any (co.items);
  end loop;
  return sent;
end;
$$;
revoke execute on function private.ping_phones() from public, anon, authenticated;

select cron.schedule('ping-phones', '* * * * *', 'select private.ping_phones()');

-- ---------------------------------------------------------------------------
-- Removing a part is editing
-- ---------------------------------------------------------------------------
-- Deleting a business record (a customer, a punch, an invoice) needs the
-- money level. Removing a line from a draft, a break, a work mark or a job
-- task is editing the record it belongs to, so paperwork may. The billing
-- lock still refuses it once the parent is issued or billed.

do $$
declare
  t text;
begin
  foreach t in array array['invoice_lines', 'work_report_lines', 'breaks', 'work_marks', 'job_tasks'] loop
    execute format('drop policy %1$s_delete on public.%1$s', t);
    execute format($f$
      create policy %1$s_delete on public.%1$s for delete to authenticated
        using (company_id = any ((select private.companies_at_least('paperwork'))::uuid[]))
    $f$, t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Batched writes
-- ---------------------------------------------------------------------------
-- One agent request often writes several rows that belong together: a draft
-- invoice and its lines, two hundred imported customers. apply_changes runs a
-- list of inserts, updates and deletes as the caller, in one transaction, so
-- they land together or not at all, the policies and the billing lock judge
-- every row, and undo reverses the request as one.
--
--   {"op": "insert", "table": "customers", "rows": [{...}], "if_absent": true}
--   {"op": "update", "table": "jobs", "id": "...", "set": {...}}
--   {"op": "delete", "table": "appointments", "ids": ["..."]}
--
-- company_id is always the one named; rows carrying an id that already exists
-- come back unchanged with if_absent, which makes retries safe.

create or replace function public.apply_changes(p_company uuid, p_ops jsonb) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  op jsonb;
  t text;
  r jsonb;
  out_rows jsonb;
  results jsonb := '[]'::jsonb;
  allowed_cols text[];
  keys text[];
  bad text;
  n integer;
  writable constant text[] := array[
    'customers', 'work_categories', 'jobs', 'job_tasks', 'appointments', 'punches', 'breaks', 'work_marks',
    'expenses', 'invoices', 'invoice_lines', 'work_reports', 'work_report_lines', 'attachments'];
  never constant text[] := array['company_id', 'created_at', 'updated_at', 'created_by'];
begin
  if jsonb_typeof(p_ops) <> 'array' then
    raise exception 'bad_request' using detail = 'p_ops must be a list of changes.', errcode = 'P0001';
  end if;
  for op in select value from jsonb_array_elements(p_ops)
  loop
    t := op ->> 'table';
    if t is null or not (t = any (writable)) then
      raise exception 'bad_request' using detail = format('Unknown or read-only table: %s.', coalesce(t, '(none)')), errcode = 'P0001';
    end if;
    select array_agg(a.attname::text) into allowed_cols
      from pg_catalog.pg_attribute a
     where a.attrelid = format('public.%I', t)::regclass and a.attnum > 0 and not a.attisdropped;

    if op ->> 'op' = 'insert' then
      out_rows := '[]'::jsonb;
      for r in select value from jsonb_array_elements(coalesce(op -> 'rows', '[]'::jsonb))
      loop
        select array_agg(k) into keys from jsonb_object_keys(r) k where not (k = any (never));
        select k into bad from unnest(keys) k where not (k = any (allowed_cols)) limit 1;
        if bad is not null then
          raise exception 'bad_request' using detail = format('%s has no field "%s".', t, bad), errcode = 'P0001';
        end if;
        keys := array_append(coalesce(keys, '{}'), 'company_id');
        r := r || jsonb_build_object('company_id', p_company);
        execute format(
          'insert into public.%1$I (%2$s) select %3$s from jsonb_populate_record(null::public.%1$I, $1) r %4$s returning to_jsonb(%1$I.*)',
          t,
          (select string_agg(format('%I', k), ', ') from unnest(keys) k),
          (select string_agg(format('r.%I', k), ', ') from unnest(keys) k),
          case when (op ->> 'if_absent')::boolean and r ? 'id' then 'on conflict (id) do nothing' else '' end)
          into r using r;
        if r is null then
          -- Already there from an earlier attempt: hand back what exists.
          execute format('select to_jsonb(x) || ''{"existed": true}'' from public.%I x where x.id = $1::uuid and x.company_id = $2', t)
            into r using (op -> 'rows' -> (jsonb_array_length(out_rows))) ->> 'id', p_company;
          if r is null then
            raise exception 'conflict' using detail = format('A %s record with that id belongs elsewhere.', t), errcode = 'P0001';
          end if;
        end if;
        out_rows := out_rows || jsonb_build_array(r);
      end loop;
      results := results || jsonb_build_array(jsonb_build_object('op', 'insert', 'table', t, 'rows', out_rows));

    elsif op ->> 'op' = 'update' then
      r := coalesce(op -> 'set', '{}'::jsonb);
      select array_agg(k) into keys from jsonb_object_keys(r) k;
      select k into bad from unnest(keys) k where not (k = any (allowed_cols)) or k = any (never) or k = 'id' limit 1;
      if bad is not null then
        raise exception 'bad_request' using detail = format('%s field "%s" can''t be changed this way.', t, bad), errcode = 'P0001';
      end if;
      if keys is null then
        raise exception 'bad_request' using detail = 'Nothing to change.', errcode = 'P0001';
      end if;
      execute format(
        'update public.%1$I t set (%2$s) = (select %3$s from jsonb_populate_record(null::public.%1$I, $1) r) where t.id = $2 and t.company_id = $3 returning to_jsonb(t.*)',
        t,
        (select string_agg(format('%I', k), ', ') from unnest(keys) k),
        (select string_agg(format('r.%I', k), ', ') from unnest(keys) k))
        into r using r, (op ->> 'id')::uuid, p_company;
      if r is null then
        raise exception 'not_found' using detail = format('No %s record %s, or no access to it.', t, op ->> 'id'), errcode = 'P0001';
      end if;
      results := results || jsonb_build_array(jsonb_build_object('op', 'update', 'table', t, 'row', r));

    elsif op ->> 'op' = 'delete' then
      execute format('with d as (delete from public.%I where company_id = $2 and id = any ($1) returning 1) select count(*) from d', t)
        into n using (select array_agg(value::uuid) from jsonb_array_elements_text(op -> 'ids')), p_company;
      if n < jsonb_array_length(coalesce(op -> 'ids', '[]'::jsonb)) then
        raise exception 'not_found'
          using detail = format('%s of %s %s records weren''t there, or this connection can''t delete them.',
                                jsonb_array_length(op -> 'ids') - n, jsonb_array_length(op -> 'ids'), t),
                hint = 'Deleting needs the money level.', errcode = 'P0001';
      end if;
      results := results || jsonb_build_array(jsonb_build_object('op', 'delete', 'table', t, 'deleted', n));
    else
      raise exception 'bad_request' using detail = format('Unknown op: %s.', coalesce(op ->> 'op', '(none)')), errcode = 'P0001';
    end if;
  end loop;
  return results;
end;
$$;
revoke execute on function public.apply_changes(uuid, jsonb) from public, anon;
grant execute on function public.apply_changes(uuid, jsonb) to authenticated;

-- ---------------------------------------------------------------------------
-- Undo
-- ---------------------------------------------------------------------------
-- One request is one transaction, so undo works on transactions: undoing any
-- event reverses everything its request changed, newest first. It runs with
-- the caller's rights, so the billing lock and the permission levels decide
-- what can be reversed: a draft can be deleted, a paid invoice can go back to
-- unpaid, an issued invoice can't go back to draft (void it instead), and
-- reversing a creation is a delete, which needs the money level.

alter table public.audit_events add column txid bigint default (pg_current_xact_id()::text::bigint);
create index audit_events_txid_idx on public.audit_events (company_id, txid);

-- A connection's last_seen_at moves on every agent write; that's bookkeeping,
-- not a change anyone made, and it would tie every agent request to a
-- connection record undo can't touch.
create or replace function private.audit() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  b jsonb;
  a jsonb;
  cid uuid;
  cli text := private.client_id();
  src text;
  conn uuid;
  noise constant text[] := '{updated_at,last_seen_at}';
begin
  if tg_op <> 'INSERT' then b := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then a := to_jsonb(new); end if;
  if tg_op = 'UPDATE' and (b - noise) = (a - noise) then
    return null;
  end if;
  if tg_table_name = 'companies' then
    cid := coalesce(a ->> 'id', b ->> 'id')::uuid;
  else
    cid := coalesce(a ->> 'company_id', b ->> 'company_id')::uuid;
  end if;
  -- A whole company being deleted takes its history with it.
  if not exists (select 1 from public.companies c where c.id = cid) then
    return null;
  end if;
  -- Secrets never enter history.
  if tg_table_name = 'devices' then
    b := b - 'relay_secret';
    a := a - 'relay_secret';
  end if;

  if coalesce(current_setting('app.import', true), '') = 'on' then
    src := 'import';
  elsif cli is not null then
    src := 'agent';
    select c.id into conn from public.agent_connections c
     where c.company_id = cid and c.user_id = auth.uid() and c.client_id = cli;
  elsif auth.uid() is null then
    src := 'system';
  else
    src := 'app';
  end if;

  insert into public.audit_events (company_id, actor_user_id, connection_id, client_id, source, table_name, record_id, action, before, after)
  values (cid, auth.uid(), conn, cli, src, tg_table_name, coalesce(a ->> 'id', b ->> 'id')::uuid, lower(tg_op), b, a);
  return null;
end;
$$;

-- Undo marks the reversed events; history is otherwise untouchable. Only a
-- transaction that just changed those same records, and nothing else, can
-- mark them.
create or replace function private.mark_undone(p_company uuid, p_txid bigint) returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  now_tx bigint := pg_current_xact_id()::text::bigint;
  first_new bigint;
begin
  if private.access_level(p_company) not in ('paperwork', 'money') then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  select min(e.id) into first_new from public.audit_events e where e.company_id = p_company and e.txid = now_tx;
  if first_new is null then
    return null;
  end if;
  if exists (select 1 from public.audit_events n
              where n.company_id = p_company and n.txid = now_tx
                and not exists (select 1 from public.audit_events o
                                 where o.company_id = p_company and o.txid = p_txid
                                   and o.table_name = n.table_name and o.record_id = n.record_id)) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  update public.audit_events set undone_by = first_new
   where company_id = p_company and txid = p_txid and undone_by is null;
  return first_new;
end;
$$;
revoke execute on function private.mark_undone(uuid, bigint) from public, anon;
grant execute on function private.mark_undone(uuid, bigint) to authenticated;

create or replace function public.undo_change(p_event bigint) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  target public.audit_events;
  e public.audit_events;
  cur jsonb;
  keys text[];
  cols text;
  reversed integer := 0;
  skipped integer := 0;
  n integer;
  why text;
  undoable constant text[] := array[
    'customers', 'work_categories', 'jobs', 'job_tasks', 'appointments', 'punches', 'breaks', 'work_marks',
    'expenses', 'invoices', 'invoice_lines', 'work_reports', 'work_report_lines', 'attachments'];
begin
  select * into target from public.audit_events where id = p_event;
  if target.id is null then
    raise exception 'not_found' using detail = 'No such change, or no access to it.', errcode = 'P0001';
  end if;
  if target.undone_by is not null then
    raise exception 'already_undone' using detail = format('Change %s was already undone by change %s.', p_event, target.undone_by), errcode = 'P0001';
  end if;
  if target.txid is null then
    raise exception 'not_reversible' using detail = 'This change predates undo.', errcode = 'P0001';
  end if;
  if exists (select 1 from public.audit_events x
              where x.company_id = target.company_id and x.txid = target.txid
                and not (x.table_name = any (undoable))) then
    raise exception 'not_reversible'
      using detail = 'This request changed settings, connections or devices, which undo does not cover.',
            hint = 'Change them back directly.', errcode = 'P0001';
  end if;

  -- Newest first, except that a punch or expense that only moved with a
  -- document goes last: reversing the document or line moves it back, and the
  -- billing lock refuses moving it any other way.
  for e in
    select * from public.audit_events x
     where x.company_id = target.company_id and x.txid = target.txid
     order by (x.table_name in ('punches', 'expenses') and x.action = 'update'
               and not exists (select 1 from jsonb_object_keys(x.after) k
                                where k not in ('billing_status', 'invoice_id', 'report_id', 'updated_at')
                                  and (x.after -> k) is distinct from (x.before -> k))),
              x.id desc
  loop
    execute format('select to_jsonb(t) from public.%I t where t.id = $1', e.table_name) into cur using e.record_id;
    begin
      if e.action = 'insert' then
        if cur is null then
          skipped := skipped + 1;
          continue;
        end if;
        if (cur - 'updated_at') <> (e.after - 'updated_at') then
          raise exception 'changed_since';
        end if;
        execute format('delete from public.%I where id = $1', e.table_name) using e.record_id;
        -- The policies hide rows a level may not delete rather than refusing.
        get diagnostics n = row_count;
        if n = 0 then
          raise exception 'permission_level' using detail = 'Reversing a creation deletes the record, which needs the money level.';
        end if;
      elsif e.action = 'delete' then
        if cur is not null then
          skipped := skipped + 1;
          continue;
        end if;
        execute format('insert into public.%1$I select * from jsonb_populate_record(null::public.%1$I, $1)', e.table_name)
          using e.before;
      else
        select array_agg(k) into keys from jsonb_object_keys(e.after) k
         where k not in ('updated_at') and (e.after -> k) is distinct from (e.before -> k);
        if keys is null or cur is null then
          skipped := skipped + 1;
          continue;
        end if;
        -- Already back where it was (a cascade earlier in this undo did it).
        if not exists (select 1 from unnest(keys) k where (cur -> k) is distinct from (e.before -> k)) then
          skipped := skipped + 1;
          continue;
        end if;
        if exists (select 1 from unnest(keys) k where (cur -> k) is distinct from (e.after -> k)) then
          raise exception 'changed_since';
        end if;
        select string_agg(format('%I', k), ', ') into cols from unnest(keys) k;
        execute format('update public.%1$I t set (%2$s) = (select %3$s from jsonb_populate_record(null::public.%1$I, $1) r) where t.id = $2',
                       e.table_name, cols, (select string_agg(format('r.%I', k), ', ') from unnest(keys) k))
          using e.before, e.record_id;
        get diagnostics n = row_count;
        if n = 0 then
          raise exception 'permission_level' using detail = 'This connection can''t change that record.';
        end if;
      end if;
      reversed := reversed + 1;
    exception
      when others then
        get stacked diagnostics why = pg_exception_detail;
        if sqlerrm = 'changed_since' then
          raise exception 'changed_since'
            using detail = format('The %s record %s changed after change %s.', e.table_name, e.record_id, e.id),
                  hint = 'Undo the later changes first, or edit the record directly.', errcode = 'P0001';
        end if;
        raise exception 'not_reversible'
          using detail = format('Reversing change %s on %s was refused: %s%s', e.id, e.table_name, sqlerrm,
                                coalesce(' (' || nullif(why, '') || ')', '')),
                hint = case when e.table_name in ('invoices', 'work_reports')
                            then 'An issued document can''t return to draft; void it instead. A paid one can be marked unpaid.'
                            else 'Check the level this connection has; reversing a creation is a delete.' end,
                errcode = 'P0001';
    end;
  end loop;

  return jsonb_build_object('undone_by', private.mark_undone(target.company_id, target.txid),
                            'reversed', reversed, 'already_reversed', skipped);
end;
$$;
revoke execute on function public.undo_change(bigint) from public, anon;
grant execute on function public.undo_change(bigint) to authenticated;
