-- Restoring an export bundle. One call, one transaction: rows go in through
-- the privileged import path (issued and paid documents keep their status and
-- numbers, open punches stay open), the result is checked against what the
-- bundle says it holds, and anything that doesn't match rolls the whole import
-- back. A dry run does all of it and then rolls back on purpose.
--
-- Callable only with the service role key (the installer and the export CLI),
-- never by a signed-in user or an agent.

-- Customers' bookings made before a restore were announced in their time.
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
          now());
  return null;
end;
$$;

-- The tables a bundle carries, in the order their references allow.
create or replace function private.bundle_tables() returns text[]
language sql immutable
as $$
  select array[
    'work_categories', 'customers', 'jobs', 'job_tasks', 'appointments', 'invoices', 'work_reports',
    'punches', 'breaks', 'work_marks', 'expenses', 'invoice_lines', 'work_report_lines', 'attachments',
    'attention_items'
  ]
$$;

-- Counts and money totals for one company: the numbers an import must
-- reproduce exactly. The export CLI writes the same summary into the manifest.
create or replace function public.company_summary(p_company uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  t text;
  n bigint;
  counts jsonb := '{}';
begin
  foreach t in array private.bundle_tables() loop
    execute format('select count(*) from public.%I where company_id = $1', t) into n using p_company;
    counts := counts || jsonb_build_object(t, n);
  end loop;
  return jsonb_build_object(
    'counts', counts,
    'invoices', (select coalesce(jsonb_object_agg(status, jsonb_build_object('count', c, 'total', s)), '{}')
                   from (select status, count(*) c, sum(total)::text s from public.invoices where company_id = p_company group by status) x),
    'reports', (select coalesce(jsonb_object_agg(status, jsonb_build_object('count', c, 'total', s)), '{}')
                  from (select status, count(*) c, sum(total)::text s from public.work_reports where company_id = p_company group by status) x),
    'punches', (select coalesce(jsonb_object_agg(k, c), '{}')
                  from (select billing_status || case when end_at is null then ':open' else '' end k, count(*) c
                          from public.punches where company_id = p_company group by 1) x),
    'expenses', (select coalesce(jsonb_object_agg(billing_status, jsonb_build_object('count', c, 'total', s)), '{}')
                   from (select billing_status, count(*) c, sum(amount)::text s from public.expenses where company_id = p_company group by billing_status) x)
  );
end;
$$;

create or replace function public.import_bundle(
  p_company uuid,
  p_owner uuid,
  p_company_settings jsonb,
  p_data jsonb,
  p_expected jsonb,
  p_dry_run boolean default false
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  t text;
  remapped jsonb;
  actual jsonb;
  report jsonb;
  max_number int;
begin
  if not exists (select 1 from public.memberships m where m.company_id = p_company and m.user_id = p_owner and m.role = 'owner') then
    raise exception 'not_found' using detail = 'The target company or its owner does not exist.', errcode = 'P0001';
  end if;
  if exists (select 1 from public.jobs where company_id = p_company)
     or exists (select 1 from public.customers where company_id = p_company) then
    raise exception 'not_empty' using detail = 'Restore into a company with no customers or jobs yet.', errcode = 'P0001';
  end if;

  begin
    perform set_config('app.import', 'on', true);

    -- Company settings, except identity and counters.
    update public.companies c set
      name = coalesce(p_company_settings ->> 'name', c.name),
      currency = coalesce(p_company_settings ->> 'currency', c.currency),
      time_zone = coalesce(p_company_settings ->> 'time_zone', c.time_zone),
      default_hourly_rate = (p_company_settings ->> 'default_hourly_rate')::numeric,
      tax_label = p_company_settings ->> 'tax_label',
      tax_rate = (p_company_settings ->> 'tax_rate')::numeric,
      payment_terms_days = (p_company_settings ->> 'payment_terms_days')::int,
      invoice_notes = p_company_settings ->> 'invoice_notes',
      payment_methods = coalesce(array(select jsonb_array_elements_text(p_company_settings -> 'payment_methods')), '{}'),
      phone = p_company_settings ->> 'phone',
      email = p_company_settings ->> 'email',
      address = p_company_settings ->> 'address',
      license_number = p_company_settings ->> 'license_number'
    where c.id = p_company;

    foreach t in array private.bundle_tables() loop
      if jsonb_typeof(p_data -> t) = 'array' and jsonb_array_length(p_data -> t) > 0 then
        -- Every row lands in the target company, and every person in it becomes
        -- the target owner (single-user installs; crews are not supported yet).
        select jsonb_agg(
                 r || jsonb_build_object('company_id', p_company)
                   || case when r ? 'user_id' then jsonb_build_object('user_id', p_owner) else '{}' end
                   || case when r ? 'created_by' then jsonb_build_object('created_by', p_owner) else '{}' end
                   || case when t = 'attention_items' then jsonb_build_object('acknowledged_by_connection', null) else '{}' end)
          into remapped
          from jsonb_array_elements(p_data -> t) r;
        execute format('insert into public.%I select * from jsonb_populate_recordset(null::public.%I, $1)', t, t) using remapped;
      end if;
    end loop;

    -- The next number issued follows the highest one restored.
    select max(number) into max_number from public.invoices where company_id = p_company;
    update public.companies
       set invoice_sequence = greatest(invoice_sequence, coalesce(max_number, 0),
                                       coalesce((p_company_settings ->> 'invoice_sequence')::int, 0))
     where id = p_company;

    actual := public.company_summary(p_company);
    report := jsonb_build_object('expected', p_expected, 'actual', actual, 'matches', actual = p_expected, 'dry_run', p_dry_run);

    if actual is distinct from p_expected then
      raise exception 'verify_failed' using detail = report::text, errcode = 'P0001';
    end if;
    if p_dry_run then
      raise exception 'dry_run' using detail = report::text, errcode = 'P0001';
    end if;
  exception
    when others then
      if sqlerrm = 'dry_run' then
        return report; -- everything above is rolled back to the block's start
      end if;
      raise;
  end;

  perform set_config('app.import', '', true);
  return report;
end;
$$;

revoke execute on function public.company_summary(uuid) from public, anon, authenticated;
revoke execute on function public.import_bundle(uuid, uuid, jsonb, jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.company_summary(uuid) to service_role;
grant execute on function public.import_bundle(uuid, uuid, jsonb, jsonb, jsonb, boolean) to service_role;
