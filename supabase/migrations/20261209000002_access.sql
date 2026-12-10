-- Who may do what. Three levels, the owner's choice per connected agent:
--
--   look       read only
--   paperwork  also create and edit operational records and drafts
--   money      also issue, mark paid, void and delete
--
-- A request signed in through an OAuth client (an outside agent) carries the
-- client_id claim; its level comes from agent_connections, read on every
-- request, so a revoke or downgrade is immediate. A first-party session (the
-- phone app, the web desk) has no client_id: owners act at 'money', other
-- members at 'paperwork'. Tool lists in the MCP server mirror this, but the
-- database is what refuses.

create or replace function private.client_id() returns text
language sql stable
as $$ select nullif(auth.jwt() ->> 'client_id', '') $$;

-- True only for the privileged import path: a service or superuser role that
-- has also switched import mode on for its transaction. Signed-in users can
-- never be either.
create or replace function private.importing() returns boolean
language sql stable
as $$
  select coalesce(current_setting('app.import', true), '') = 'on'
     and current_user in ('postgres', 'service_role', 'supabase_admin')
$$;

-- The calling request's level in one company.
create or replace function private.access_level(cid uuid) returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  cli text := private.client_id();
  member_role text;
  agent_level text;
begin
  if uid is null then
    return 'none';
  end if;
  select m.role into member_role from public.memberships m where m.company_id = cid and m.user_id = uid;
  if member_role is null then
    return 'none';
  end if;
  if cli is null then
    return case member_role when 'owner' then 'money' else 'paperwork' end;
  end if;
  select c.level into agent_level
    from public.agent_connections c
   where c.company_id = cid and c.user_id = uid and c.client_id = cli and c.revoked_at is null;
  if agent_level is null then
    return 'none';
  end if;
  -- An agent never outranks the person it acts for.
  if member_role <> 'owner' and agent_level = 'money' then
    return 'paperwork';
  end if;
  return agent_level;
end;
$$;

-- Company id lists for RLS. Wrapped in (select ...) inside policies so they
-- run once per statement, not once per row.
create or replace function private.companies_at_least(min_level text) returns uuid[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(array_agg(m.company_id), '{}')
    from public.memberships m
   where m.user_id = auth.uid()
     and case private.access_level(m.company_id)
           when 'money' then 3 when 'paperwork' then 2 when 'look' then 1 else 0 end
         >= case min_level when 'money' then 3 when 'paperwork' then 2 when 'look' then 1 else 99 end
$$;

create or replace function private.require_level(cid uuid, min_level text, what text) returns void
language plpgsql stable
as $$
declare
  have text := private.access_level(cid);
  rank_have int := case have when 'money' then 3 when 'paperwork' then 2 when 'look' then 1 else 0 end;
  rank_need int := case min_level when 'money' then 3 when 'paperwork' then 2 when 'look' then 1 else 99 end;
begin
  if private.importing() or current_user in ('postgres', 'service_role', 'supabase_admin') then
    return;
  end if;
  if rank_have < rank_need then
    raise exception 'permission_level'
      using detail = format('%s needs the "%s" level; this connection has "%s".', what, min_level, have),
            hint = 'The owner can raise the level in Settings > Connected agents.',
            errcode = '42501';
  end if;
end;
$$;

grant usage on schema private to authenticated, service_role;
grant execute on all functions in schema private to authenticated, service_role;

-- Nothing is readable without signing in.
revoke all on all tables in schema public from anon;
alter default privileges in schema public revoke all on tables from anon;

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------

alter table public.companies enable row level security;
alter table public.memberships enable row level security;
alter table public.agent_connections enable row level security;
alter table public.customers enable row level security;
alter table public.work_categories enable row level security;
alter table public.jobs enable row level security;
alter table public.job_tasks enable row level security;
alter table public.appointments enable row level security;
alter table public.invoices enable row level security;
alter table public.work_reports enable row level security;
alter table public.punches enable row level security;
alter table public.breaks enable row level security;
alter table public.work_marks enable row level security;
alter table public.expenses enable row level security;
alter table public.invoice_lines enable row level security;
alter table public.work_report_lines enable row level security;
alter table public.attachments enable row level security;
alter table public.audit_events enable row level security;
alter table public.attention_items enable row level security;
alter table public.devices enable row level security;
alter table public.pairing_tokens enable row level security;
alter table public.import_runs enable row level security;

-- Companies: readable at any level; settings editable by the owner's own
-- sessions and by agents at 'money' (they shape what invoices say). Created
-- only through create_company().
create policy companies_read on public.companies for select to authenticated
  using (id = any ((select private.companies_at_least('look'))::uuid[]));
create policy companies_update on public.companies for update to authenticated
  using (id = any ((select private.companies_at_least('money'))::uuid[]))
  with check (id = any ((select private.companies_at_least('money'))::uuid[]));

create policy memberships_read on public.memberships for select to authenticated
  using (company_id = any ((select private.companies_at_least('look'))::uuid[]));

-- Agent connections: visible at any level (an agent may ask what it can do),
-- but created, changed and revoked only from a first-party owner session. An
-- agent can never grant itself anything.
create policy agent_connections_read on public.agent_connections for select to authenticated
  using (company_id = any ((select private.companies_at_least('look'))::uuid[]));
create policy agent_connections_write on public.agent_connections for all to authenticated
  using ((select private.client_id()) is null and company_id = any ((select private.companies_at_least('money'))::uuid[]))
  with check ((select private.client_id()) is null and company_id = any ((select private.companies_at_least('money'))::uuid[])
              and user_id = (select auth.uid()));

-- Operational tables: read at 'look', create and edit at 'paperwork', delete
-- at 'money'. Billing tables add status rules in triggers.
do $$
declare
  t text;
begin
  foreach t in array array[
    'customers', 'work_categories', 'jobs', 'job_tasks', 'appointments', 'invoices', 'work_reports',
    'punches', 'breaks', 'work_marks', 'expenses', 'invoice_lines', 'work_report_lines', 'attachments'
  ] loop
    execute format($f$
      create policy %1$s_read on public.%1$s for select to authenticated
        using (company_id = any ((select private.companies_at_least('look'))::uuid[]));
      create policy %1$s_insert on public.%1$s for insert to authenticated
        with check (company_id = any ((select private.companies_at_least('paperwork'))::uuid[]));
      create policy %1$s_update on public.%1$s for update to authenticated
        using (company_id = any ((select private.companies_at_least('paperwork'))::uuid[]))
        with check (company_id = any ((select private.companies_at_least('paperwork'))::uuid[]));
      create policy %1$s_delete on public.%1$s for delete to authenticated
        using (company_id = any ((select private.companies_at_least('money'))::uuid[]));
    $f$, t);
  end loop;
end;
$$;

-- History is read-only for everyone; triggers write it.
create policy audit_events_read on public.audit_events for select to authenticated
  using (company_id = any ((select private.companies_at_least('look'))::uuid[]));

-- Attention: read at any level. Acknowledging goes through
-- acknowledge_attention(), which any level may call and which touches nothing
-- else; there is no direct write.
create policy attention_read on public.attention_items for select to authenticated
  using (company_id = any ((select private.companies_at_least('look'))::uuid[]));

-- Devices, pairing tokens and imports hold secrets or move whole datasets:
-- first-party owner sessions only, never an agent.
create policy devices_owner on public.devices for all to authenticated
  using ((select private.client_id()) is null and company_id = any ((select private.companies_at_least('paperwork'))::uuid[]))
  with check ((select private.client_id()) is null and company_id = any ((select private.companies_at_least('paperwork'))::uuid[]));
create policy pairing_tokens_owner on public.pairing_tokens for select to authenticated
  using ((select private.client_id()) is null and company_id = any ((select private.companies_at_least('money'))::uuid[]));
create policy import_runs_owner on public.import_runs for select to authenticated
  using ((select private.client_id()) is null and company_id = any ((select private.companies_at_least('money'))::uuid[]));
