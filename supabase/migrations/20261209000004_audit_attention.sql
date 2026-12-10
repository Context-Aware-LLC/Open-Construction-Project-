-- Housekeeping triggers, the audit trail, the attention list and the RPCs
-- clients call directly.

-- ---------------------------------------------------------------------------
-- updated_at
-- ---------------------------------------------------------------------------

create or replace function private.touch() returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'companies', 'memberships', 'agent_connections', 'customers', 'work_categories', 'jobs', 'job_tasks',
    'appointments', 'invoices', 'work_reports', 'punches', 'breaks', 'work_marks', 'expenses',
    'invoice_lines', 'work_report_lines', 'attachments', 'attention_items', 'devices'
  ] loop
    execute format('create trigger %1$s_touch before update on public.%1$s for each row execute function private.touch()', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Audit: every change, with the agent connection that made it.
-- ---------------------------------------------------------------------------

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
begin
  if tg_op <> 'INSERT' then b := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then a := to_jsonb(new); end if;
  if tg_op = 'UPDATE' and (b - 'updated_at') = (a - 'updated_at') then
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

do $$
declare
  t text;
begin
  foreach t in array array[
    'companies', 'memberships', 'agent_connections', 'customers', 'work_categories', 'jobs', 'job_tasks',
    'appointments', 'invoices', 'work_reports', 'punches', 'breaks', 'work_marks', 'expenses',
    'invoice_lines', 'work_report_lines', 'attachments', 'devices'
  ] loop
    execute format('create trigger %1$s_audit after insert or update or delete on public.%1$s for each row execute function private.audit()', t);
  end loop;
end;
$$;

-- Agents see their own effect in one place: what each connection changed.
create or replace function private.touch_connection() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.connection_id is not null then
    update public.agent_connections set last_seen_at = new.at where id = new.connection_id;
  end if;
  return null;
end;
$$;
create trigger audit_events_touch_connection after insert on public.audit_events
  for each row execute function private.touch_connection();

-- ---------------------------------------------------------------------------
-- Attention list
-- ---------------------------------------------------------------------------

-- Every change to an item bumps the company's revision and stamps the item
-- with it, so "what changed since revision N" is an index range scan and
-- "anything new?" is one read of one integer.
create or replace function private.attention_bump() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update public.companies set attention_revision = attention_revision + 1
   where id = new.company_id
   returning attention_revision into new.revision;
  return new;
end;
$$;
create trigger attention_items_bump before insert or update on public.attention_items
  for each row execute function private.attention_bump();

-- A booking made by a customer (the web booking page) matters right away.
-- Bookings the owner or their agent made need no announcement.
create or replace function private.attention_on_booking() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  who text;
begin
  if new.source <> 'web' then
    return null;
  end if;
  select c.name into who from public.customers c where c.id = new.customer_id;
  insert into public.attention_items (company_id, kind, subject_table, subject_id, priority, title, due_at)
  values (new.company_id, 'new_booking', 'appointments', new.id, 'urgent',
          format('New booking: %s on %s (%s)', coalesce(who, 'a customer'), new.date, coalesce(new.time::text, new.half)),
          now());
  return null;
end;
$$;
create trigger appointments_attention after insert on public.appointments
  for each row execute function private.attention_on_booking();

-- ---------------------------------------------------------------------------
-- RPCs
-- ---------------------------------------------------------------------------

-- First sign-in: make a company and its owner. First-party sessions only.
create or replace function public.create_company(p_name text, p_currency text default 'USD', p_time_zone text default 'UTC')
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  cid uuid;
begin
  if uid is null or private.client_id() is not null then
    raise exception 'not_allowed' using detail = 'Only the owner, signed in directly, can create a company.', errcode = '42501';
  end if;
  insert into public.companies (name, currency, time_zone) values (p_name, p_currency, p_time_zone) returning id into cid;
  insert into public.memberships (company_id, user_id, role) values (cid, uid, 'owner');
  return cid;
end;
$$;

-- What the calling session may do in a company: look, paperwork, money or none.
create or replace function public.my_access(p_company uuid) returns text
language sql stable security definer set search_path = ''
as $$ select private.access_level(p_company) $$;

-- The heartbeat check. Returns {revision, changed:false} when nothing moved
-- since `p_since`; otherwise the open items that changed after it.
create or replace function public.attention_changes(p_company uuid, p_since bigint default 0)
returns jsonb
language plpgsql stable
as $$
declare
  rev bigint;
begin
  select c.attention_revision into rev from public.companies c where c.id = p_company;
  if rev is null then
    raise exception 'not_found' using detail = 'No such company, or no access to it.', errcode = 'P0001';
  end if;
  if rev <= coalesce(p_since, 0) then
    return jsonb_build_object('revision', rev, 'changed', false);
  end if;
  return jsonb_build_object(
    'revision', rev,
    'changed', true,
    'items', coalesce((
      select jsonb_agg(to_jsonb(i) order by i.priority = 'urgent' desc, i.created_at)
        from public.attention_items i
       where i.company_id = p_company and i.revision > coalesce(p_since, 0)
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.acknowledge_attention(p_item uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  cid uuid;
  conn uuid;
begin
  select i.company_id into cid from public.attention_items i where i.id = p_item;
  if cid is null or private.access_level(cid) = 'none' then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  select c.id into conn from public.agent_connections c
   where c.company_id = cid and c.user_id = auth.uid() and c.client_id = private.client_id();
  update public.attention_items
     set acknowledged_at = coalesce(acknowledged_at, now()),
         acknowledged_by_connection = coalesce(acknowledged_by_connection, conn)
   where id = p_item;
end;
$$;

revoke execute on function public.create_company(text, text, text) from public, anon;
revoke execute on function public.my_access(uuid) from public, anon;
revoke execute on function public.attention_changes(uuid, bigint) from public, anon;
revoke execute on function public.acknowledge_attention(uuid) from public, anon;
grant execute on function public.create_company(text, text, text) to authenticated;
grant execute on function public.my_access(uuid) to authenticated;
grant execute on function public.attention_changes(uuid, bigint) to authenticated;
grant execute on function public.acknowledge_attention(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Storage: one private bucket; the first folder of every path is the company.
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public) values ('company-files', 'company-files', false)
on conflict (id) do nothing;

create policy company_files_read on storage.objects for select to authenticated
  using (bucket_id = 'company-files'
         and (storage.foldername(name))[1] in (select unnest((select private.companies_at_least('look')))::text));
create policy company_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'company-files'
              and (storage.foldername(name))[1] in (select unnest((select private.companies_at_least('paperwork')))::text));
create policy company_files_update on storage.objects for update to authenticated
  using (bucket_id = 'company-files'
         and (storage.foldername(name))[1] in (select unnest((select private.companies_at_least('paperwork')))::text));
create policy company_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'company-files'
         and (storage.foldername(name))[1] in (select unnest((select private.companies_at_least('money')))::text));
