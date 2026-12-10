-- The installer's health check: is this database what the code expects, with
-- every guard in place? Service role only.

create or replace function public.health() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  rls_off text[];
  missing_triggers text[];
  version text;
begin
  select coalesce(array_agg(c.relname order by c.relname), '{}') into rls_off
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;

  select coalesce(array_agg(t order by t), '{}') into missing_triggers
    from unnest(array[
      'punches_billing_guard', 'expenses_billing_guard', 'breaks_billing_guard',
      'invoice_lines_guard', 'invoice_lines_claims', 'work_report_lines_guard', 'work_report_lines_claims',
      'invoices_guard', 'invoices_carry', 'work_reports_guard', 'work_reports_carry'
    ]) t
   where not exists (select 1 from pg_trigger g where g.tgname = t and not g.tgisinternal);

  begin
    select max(m.version) into version from supabase_migrations.schema_migrations m;
  exception when undefined_table then
    version := null;
  end;

  return jsonb_build_object(
    'ok', cardinality(rls_off) = 0 and cardinality(missing_triggers) = 0
          and exists (select 1 from storage.buckets b where b.id = 'company-files' and not b.public),
    'schema_version', version,
    'tables_without_rls', to_jsonb(rls_off),
    'missing_triggers', to_jsonb(missing_triggers),
    'storage_bucket', exists (select 1 from storage.buckets b where b.id = 'company-files' and not b.public),
    'companies', (select count(*) from public.companies)
  );
end;
$$;

revoke execute on function public.health() from public, anon, authenticated;
grant execute on function public.health() to service_role;
