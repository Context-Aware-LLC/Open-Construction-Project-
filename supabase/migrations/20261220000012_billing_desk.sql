-- The web desk's billing screens.
--
-- 1. delivered_at: when the owner sent an issued document to the customer.
--    Issuing a document is a book entry; sending it is a separate act that
--    happens outside this system (text, email, in person), so the owner (or
--    their agent) says when it happened. A draft can't have been sent.
-- 2. The PDFs the `document` function stores live under <company>/documents/.
--    Signed-in people can read them but only the function writes them, so a
--    customer's copy can't be swapped out after the fact.
-- 3. Undo no longer mistakes a column added after a change was recorded for
--    something that changed since (the same defect time_ok_at would have hit).

alter table public.invoices add column delivered_at timestamptz;
alter table public.work_reports add column delivered_at timestamptz;

-- Documents issued before this existed count as sent when they were issued:
-- nobody should be told that last year's invoices are waiting to go out. Done
-- with triggers off so the audit feed isn't flooded with edits nobody made.
alter table public.invoices disable trigger user;
alter table public.work_reports disable trigger user;
update public.invoices set delivered_at = issued_at where status <> 'draft' and delivered_at is null and issued_at is not null;
update public.work_reports set delivered_at = issued_at where status <> 'draft' and delivered_at is null and issued_at is not null;
alter table public.invoices enable trigger user;
alter table public.work_reports enable trigger user;

create or replace function private.document_guard() returns trigger
language plpgsql
as $$
declare
  is_invoice boolean := tg_table_name = 'invoices';
  noun text := case when tg_table_name = 'invoices' then 'invoice' else 'report' end;
  issued text := case when tg_table_name = 'invoices' then 'sent' else 'issued' end;
  line_sum numeric;
  line_count int;
  hour_sum numeric;
  company record;
  changed text[];
  editable text[] := array['status', 'paid_at', 'voided_at', 'due_date', 'notes', 'show_payment_methods', 'photo_paths', 'delivered_at', 'updated_at'];
begin
  if private.importing() then
    return coalesce(new, old);
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      perform private.fail('invalid', format('A new %s starts as a draft.', noun), format('Create it, add lines, then issue it.'));
    end if;
    if new.delivered_at is not null then
      perform private.fail('invalid', format('A draft %s can''t have been sent.', noun), 'Issue it first.');
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    perform private.require_level(old.company_id, 'money', format('Deleting an %s', noun));
    if old.status <> 'draft' then
      perform private.fail('document_locked', format('Only a draft %s can be deleted; this one is %s.', noun, old.status),
        case when old.status = 'paid' then 'Mark it unpaid, then void it.' else 'Void it instead; voided documents stay on record.' end);
    end if;
    -- Release its items before the foreign keys null their references.
    perform private.cascade(true);
    if is_invoice then
      update public.punches set billing_status = 'unbilled', invoice_id = null where invoice_id = old.id;
      update public.expenses set billing_status = 'unbilled', invoice_id = null where invoice_id = old.id;
    else
      update public.punches set billing_status = 'unbilled', report_id = null where report_id = old.id;
      update public.expenses set billing_status = 'unbilled', report_id = null where report_id = old.id;
    end if;
    perform private.cascade(false);
    return old;
  end if;

  -- UPDATE.
  if old.status = 'void' then
    perform private.fail('document_locked', format('This %s is void.', noun), 'Make a new one.');
  end if;

  if old.status = 'draft' and new.delivered_at is not null then
    perform private.fail('invalid', format('A draft %s can''t have been sent.', noun), 'Issue it first.');
  end if;

  if new.status is distinct from old.status then
    if old.status = 'draft' and new.status = issued then
      perform private.require_level(new.company_id, 'money', format('Issuing an %s', noun));
      if is_invoice then
        select coalesce(sum(l.amount), 0), count(*) into line_sum, line_count
          from public.invoice_lines l where l.invoice_id = new.id;
      else
        select coalesce(sum(l.amount), 0), count(*), coalesce(sum(l.hours), 0) into line_sum, line_count, hour_sum
          from public.work_report_lines l where l.report_id = new.id;
      end if;
      if line_count = 0 then
        perform private.fail('empty_document', format('An %s needs at least one line before it is issued.', noun));
      end if;
      if abs(line_sum - new.subtotal) >= 0.005 or abs(new.subtotal + new.tax_amount - new.total) >= 0.005 then
        perform private.fail('totals_mismatch',
          format('The %s''s totals (%s + %s tax = %s) don''t match its lines (%s).', noun, new.subtotal, new.tax_amount, new.total, line_sum),
          'Recompute the totals from the lines and save them before issuing.');
      end if;
      new.issued_at := now();
      if is_invoice then
        new.number := private.claim_invoice_number(new.company_id);
        if new.due_date is null then
          select c.time_zone, c.payment_terms_days into company from public.companies c where c.id = new.company_id;
          if company.payment_terms_days > 0 then
            new.due_date := (now() at time zone company.time_zone)::date + company.payment_terms_days;
          end if;
        end if;
      else
        new.total_hours := hour_sum;
      end if;
    elsif old.status = issued and new.status = 'paid' then
      perform private.require_level(new.company_id, 'money', format('Marking an %s paid', noun));
      new.paid_at := coalesce(new.paid_at, now());
    elsif old.status = 'paid' and new.status = issued then
      perform private.require_level(new.company_id, 'money', format('Marking an %s unpaid', noun));
      new.paid_at := null;
    elsif old.status in ('draft', issued) and new.status = 'void' then
      perform private.require_level(new.company_id, 'money', format('Voiding an %s', noun));
      new.voided_at := now();
    elsif old.status = 'paid' and new.status = 'void' then
      perform private.fail('invalid_transition', format('A paid %s can''t be voided.', noun), 'Mark it unpaid first.');
    else
      perform private.fail('invalid_transition', format('An %s can''t go from %s to %s.', noun, old.status, new.status));
    end if;
  end if;

  if old.status <> 'draft' then
    changed := private.changed_keys(to_jsonb(old), to_jsonb(new));
    if not (changed <@ editable) then
      perform private.fail('document_locked',
        format('This %s is %s; only its due date, notes and presentation can change.', noun, old.status),
        'Void it and make a new one to change what it bills.');
    end if;
  elsif is_invoice and (to_jsonb(new) ->> 'job_id') is distinct from (to_jsonb(old) ->> 'job_id')
        and exists (select 1 from public.invoice_lines l where l.invoice_id = old.id and (l.punch_id is not null or l.expense_id is not null)) then
    perform private.fail('invalid', 'Remove the punch and expense lines before moving a draft to another job.');
  end if;

  return new;
end;
$$;

-- A bundle written before delivered_at existed says nothing about it: its
-- issued documents count as sent when they were issued, as above. A bundle that
-- has the key keeps whatever it says, including "not sent yet".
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
                   || case when t = 'attention_items' then jsonb_build_object('acknowledged_by_connection', null) else '{}' end
                   || case when t in ('invoices', 'work_reports') and not (r ? 'delivered_at') and r ->> 'status' <> 'draft'
                           then jsonb_build_object('delivered_at', r -> 'issued_at') else '{}' end)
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

revoke execute on function public.import_bundle(uuid, uuid, jsonb, jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.import_bundle(uuid, uuid, jsonb, jsonb, jsonb, boolean) to service_role;

-- Stored PDFs: the function writes them; people only read them.
drop policy company_files_insert on storage.objects;
drop policy company_files_update on storage.objects;
drop policy company_files_delete on storage.objects;
create policy company_files_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'company-files'
              and (storage.foldername(name))[2] is distinct from 'documents'
              and (storage.foldername(name))[1] in (select unnest((select private.companies_at_least('paperwork')))::text));
create policy company_files_update on storage.objects for update to authenticated
  using (bucket_id = 'company-files'
         and (storage.foldername(name))[2] is distinct from 'documents'
         and (storage.foldername(name))[1] in (select unnest((select private.companies_at_least('paperwork')))::text));
create policy company_files_delete on storage.objects for delete to authenticated
  using (bucket_id = 'company-files'
         and (storage.foldername(name))[2] is distinct from 'documents'
         and (storage.foldername(name))[1] in (select unnest((select private.companies_at_least('money')))::text));

-- Undo: compare a record with how it looked when the change was recorded
-- without counting columns that were null or didn't exist yet.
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
        if jsonb_strip_nulls(cur - 'updated_at') <> jsonb_strip_nulls(e.after - 'updated_at') then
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
