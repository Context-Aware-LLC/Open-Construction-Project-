-- The phone companion's side of the server: app-only settings, pairing a
-- phone with a one-time token, a change feed for the phone's offline copy,
-- and the owner importing a dataset moved from another backend.

-- ---------------------------------------------------------------------------
-- App-only settings
-- ---------------------------------------------------------------------------
-- Things a client keeps per business that the shared schema has no column for:
-- the morning and afternoon clock times, invoice branding and layout, and the
-- like. One row per key, so two devices changing different settings never
-- overwrite each other. They shape what invoices say, so writing needs money.
create table public.company_settings (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  key text not null check (key ~ '^[a-z][a-z0-9_./-]{0,99}$'),
  value jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, key),
  unique (company_id, id)
);

alter table public.company_settings enable row level security;
create policy company_settings_read on public.company_settings for select to authenticated
  using (company_id = any ((select private.companies_at_least('look'))::uuid[]));
create policy company_settings_write on public.company_settings for all to authenticated
  using (company_id = any ((select private.companies_at_least('money'))::uuid[]))
  with check (company_id = any ((select private.companies_at_least('money'))::uuid[]));

create trigger company_settings_touch before update on public.company_settings
  for each row execute function private.touch();
create trigger company_settings_audit after insert or update or delete on public.company_settings
  for each row execute function private.audit();

-- Sets several keys at once. A JSON null removes the key.
create or replace function public.put_settings(p_company uuid, p_values jsonb) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  k text;
  v jsonb;
  r jsonb;
  out_rows jsonb := '[]';
  deleted text[] := '{}';
begin
  if jsonb_typeof(p_values) <> 'object' then
    raise exception 'bad_request' using detail = 'p_values must be an object of key: value.', errcode = 'P0001';
  end if;
  for k, v in select key, value from jsonb_each(p_values) loop
    if jsonb_typeof(v) = 'null' then
      delete from public.company_settings s where s.company_id = p_company and s.key = k;
      deleted := deleted || k;
    else
      insert into public.company_settings (company_id, key, value) values (p_company, k, v)
      on conflict (company_id, key) do update set value = excluded.value
      returning to_jsonb(company_settings.*) into r;
      out_rows := out_rows || jsonb_build_array(r);
    end if;
  end loop;
  return jsonb_build_object('rows', out_rows, 'deleted', to_jsonb(deleted));
end;
$$;
revoke execute on function public.put_settings(uuid, jsonb) from public, anon;
grant execute on function public.put_settings(uuid, jsonb) to authenticated;

-- Settings travel in export bundles, right after the work categories.
create or replace function private.bundle_tables() returns text[]
language sql immutable
as $$
  select array[
    'work_categories', 'company_settings', 'customers', 'jobs', 'job_tasks', 'appointments', 'invoices',
    'work_reports', 'punches', 'breaks', 'work_marks', 'expenses', 'invoice_lines', 'work_report_lines',
    'attachments', 'attention_items'
  ]
$$;

-- ---------------------------------------------------------------------------
-- Pairing a phone
-- ---------------------------------------------------------------------------
-- The owner (or the installer, with the service key) mints a one-time token;
-- the phone hands it to the `pair` function, which redeems it and signs the
-- phone in as the owner. Only the token's hash is stored.
create or replace function public.create_pairing_token(p_company uuid, p_ttl_minutes int default 60) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  token text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  -- Inside a security definer function current_user is the owner, so the
  -- caller's role is read from the session's SET ROLE (what PostgREST sets).
  if not (coalesce(current_setting('role', true), '') = 'service_role' or auth.role() = 'service_role') then
    if auth.uid() is null or private.client_id() is not null or private.access_level(p_company) <> 'money' then
      raise exception 'not_allowed'
        using detail = 'Only the owner, signed in directly, can pair a phone. An agent never can.', errcode = '42501';
    end if;
  end if;
  if p_ttl_minutes is null or p_ttl_minutes not between 1 and 1440 then
    raise exception 'bad_request' using detail = 'A pairing token lasts 1 to 1440 minutes.', errcode = 'P0001';
  end if;
  if not exists (select 1 from public.companies c where c.id = p_company) then
    raise exception 'not_found' using detail = 'No such company.', errcode = 'P0001';
  end if;
  delete from public.pairing_tokens t where t.company_id = p_company and t.expires_at < now();
  insert into public.pairing_tokens (company_id, token_hash, expires_at)
  values (p_company, encode(sha256(convert_to(token, 'UTF8')), 'hex'), now() + make_interval(mins => p_ttl_minutes));
  return token;
end;
$$;
revoke execute on function public.create_pairing_token(uuid, int) from public, anon;
grant execute on function public.create_pairing_token(uuid, int) to authenticated, service_role;

-- The pair function's half: marks the token used and names who the phone
-- signs in as. Unknown, used and expired tokens look the same to the caller.
create or replace function public.redeem_pairing_token(p_token text)
returns table (company_id uuid, user_id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  cid uuid;
begin
  update public.pairing_tokens t
     set used_at = now()
   where t.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
     and t.used_at is null and t.expires_at > now()
  returning t.company_id into cid;
  if cid is null then
    raise exception 'pairing_invalid'
      using detail = 'This pairing code is unknown, already used or expired.', hint = 'Make a new one.', errcode = 'P0001';
  end if;
  select m.user_id into user_id from public.memberships m
   where m.company_id = cid and m.role = 'owner' order by m.created_at limit 1;
  update public.pairing_tokens t set used_by = user_id
   where t.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
  company_id := cid;
  return next;
end;
$$;
revoke execute on function public.redeem_pairing_token(text) from public, anon, authenticated;
grant execute on function public.redeem_pairing_token(text) to service_role;

-- ---------------------------------------------------------------------------
-- The change feed
-- ---------------------------------------------------------------------------
-- The phone keeps its own copy of the business so it works offline. It asks
-- for everything once (p_since null), then for what changed since the cursor
-- it was last given.
--
-- The cursor is a transaction id: the oldest transaction still running when
-- the feed was read. Every transaction below it has finished, so the changes
-- in [p_since, cursor) are final and none can turn up later. (An event id
-- would not do: ids are handed out at insert, not commit, so a slow
-- transaction can commit an id below one the phone has already passed.)
--
-- Events only say what changed. The rows themselves come from the tables, in
-- this same snapshot; an id that no longer exists is reported gone. Reading
-- goes through the caller's policies, like any other read.
create or replace function public.sync_changes(p_company uuid, p_since bigint default null) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  cursor_now bigint := pg_snapshot_xmin(pg_current_snapshot())::text::bigint;
  t text;
  ids uuid[];
  found jsonb;
  out_rows jsonb := '{}';
  gone jsonb := '{}';
begin
  foreach t in array private.bundle_tables() loop
    if p_since is null then
      execute format('select coalesce(jsonb_agg(to_jsonb(x)), ''[]'') from public.%I x where x.company_id = $1', t)
        into found using p_company;
    else
      select coalesce(array_agg(distinct e.record_id), '{}') into ids
        from public.audit_events e
       where e.company_id = p_company and e.table_name = t and e.record_id is not null
         and e.txid >= p_since and e.txid < cursor_now;
      if cardinality(ids) = 0 then
        continue;
      end if;
      execute format('select coalesce(jsonb_agg(to_jsonb(x)), ''[]'') from public.%I x where x.company_id = $1 and x.id = any ($2)', t)
        into found using p_company, ids;
      gone := gone || jsonb_build_object(t, (
        select coalesce(jsonb_agg(i), '[]') from unnest(ids) i
         where not exists (select 1 from jsonb_array_elements(found) f where (f ->> 'id')::uuid = i)));
    end if;
    out_rows := out_rows || jsonb_build_object(t, found);
  end loop;

  return jsonb_build_object(
    'cursor', cursor_now,
    'full', p_since is null,
    'company', (select to_jsonb(c) from public.companies c where c.id = p_company),
    'memberships', (select coalesce(jsonb_agg(to_jsonb(m)), '[]') from public.memberships m where m.company_id = p_company),
    'rows', out_rows,
    'gone', gone
  );
end;
$$;
revoke execute on function public.sync_changes(uuid, bigint) from public, anon;
grant execute on function public.sync_changes(uuid, bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- Importing a moved dataset
-- ---------------------------------------------------------------------------
-- The phone moves a business from its old backend: it builds an export
-- bundle and the owner imports it here, through the same privileged path as a
-- restore (issued and paid history lands as it was), into their own company
-- while it is still empty. Never from an agent.
create or replace function public.import_own_bundle(
  p_company uuid,
  p_company_settings jsonb,
  p_data jsonb,
  p_expected jsonb,
  p_dry_run boolean default false
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null or private.client_id() is not null
     or not exists (select 1 from public.memberships m
                     where m.company_id = p_company and m.user_id = auth.uid() and m.role = 'owner') then
    raise exception 'not_allowed'
      using detail = 'Only the owner, signed in directly, can import into their business.', errcode = '42501';
  end if;
  return public.import_bundle(p_company, auth.uid(), p_company_settings, p_data, p_expected, p_dry_run);
end;
$$;
revoke execute on function public.import_own_bundle(uuid, jsonb, jsonb, jsonb, boolean) from public, anon;
grant execute on function public.import_own_bundle(uuid, jsonb, jsonb, jsonb, boolean) to authenticated;
