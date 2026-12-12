-- The change feed only brought attention items on a phone's first sync: the
-- attention list is not in the audit log the feed reads. Raised and resolved
-- items now reach the phone like any other row.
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
    elsif t = 'attention_items' then
      -- Not in the audit log, so found by the transaction that last wrote the
      -- row (xmin is its low 32 bits).
      execute 'select coalesce(jsonb_agg(to_jsonb(x)), ''[]'') from public.attention_items x
                where x.company_id = $1 and x.xmin::text::bigint >= $2'
        into found using p_company, p_since % 4294967296;
      if found = '[]'::jsonb then
        continue;
      end if;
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
