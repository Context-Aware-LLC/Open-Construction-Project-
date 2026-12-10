-- The billing lock (D18) and the invoice/report lifecycle, held by the database
-- so no client, agent or bug can get around them.
--
--  * A punch or expense on an issued document, or marked paid, is read-only
--    (its breaks too) until the document is voided or the payment undone. The
--    document froze its numbers at issue; an edit underneath would leave the
--    two disagreeing.
--  * An item's billing fields move only with its document: adding a line
--    claims the item, removing the line releases it, issuing/paying/voiding the
--    document carries every item along. The one direct move is marking unbilled
--    work paid on the spot (cash), and back.
--  * Issuing, marking paid, voiding and deleting need the 'money' level.
--
-- The privileged import path (private.importing()) bypasses all of this so a
-- restore keeps issued and paid history exactly as it was.

create or replace function private.changed_keys(a jsonb, b jsonb) returns text[]
language sql immutable
as $$
  select coalesce(array_agg(k), '{}')
    from (select jsonb_object_keys(a) as k union select jsonb_object_keys(b)) keys
   where (a -> k) is distinct from (b -> k)
$$;

-- Set by the document triggers while they move items' billing fields.
create or replace function private.in_cascade() returns boolean
language sql stable
as $$ select coalesce(current_setting('app.billing_cascade', true), '') = 'on' $$;

create or replace function private.cascade(on_off boolean) returns void
language sql
as $$ select set_config('app.billing_cascade', case when on_off then 'on' else '' end, true) $$;

create or replace function private.fail(code text, message text, hint text default null) returns void
language plpgsql
as $$
begin
  raise exception '%', code using detail = message, hint = coalesce(hint, ''), errcode = 'P0001';
end;
$$;

-- ---------------------------------------------------------------------------
-- Punches and expenses
-- ---------------------------------------------------------------------------

create or replace function private.item_guard() returns trigger
language plpgsql
as $$
declare
  label text := case tg_table_name when 'punches' then 'punch' else 'expense' end;
  allowed text[] := array['billing_status', 'invoice_id', 'report_id', 'updated_at', 'receipt_path'];
  doc_bound boolean;
begin
  if private.importing() then
    return coalesce(new, old);
  end if;

  if tg_op = 'INSERT' then
    if new.invoice_id is not null or new.report_id is not null or new.billing_status = 'billed' then
      perform private.fail('billing_fields', format('A new %s starts unbilled; add it to an invoice or report to bill it.', label));
    end if;
    if new.billing_status = 'paid' then
      perform private.require_level(new.company_id, 'money', 'Marking work paid');
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.billing_status <> 'unbilled' then
      perform private.fail('billing_locked',
        format('This %s is %s and can''t be deleted.', label, old.billing_status),
        'Void the invoice or report it is on (or mark it unpaid) first.');
    end if;
    return old;
  end if;

  -- UPDATE.
  doc_bound := old.invoice_id is not null or old.report_id is not null
            or new.invoice_id is not null or new.report_id is not null
            or old.billing_status = 'billed' or new.billing_status = 'billed';

  if not private.in_cascade() then
    -- Outside a document's own trigger, only the cash-on-the-spot move is
    -- possible: unbilled <-> paid with no document involved.
    if doc_bound and (new.billing_status, new.invoice_id, new.report_id)
                     is distinct from (old.billing_status, old.invoice_id, old.report_id) then
      perform private.fail('billing_fields',
        format('A %s''s billing follows its invoice or report.', label),
        'Add or remove the line on the document, or issue, pay or void the document.');
    end if;
    if (new.billing_status = 'paid') <> (old.billing_status = 'paid') then
      perform private.require_level(new.company_id, 'money', 'Marking work paid');
    end if;
  end if;

  -- Claim rules, kept even inside cascades as a second line of defence:
  -- join a document only while unbilled or already on it, and a dropped claim
  -- leaves the item unbilled.
  if new.invoice_id is not null and new.invoice_id is distinct from old.invoice_id and old.billing_status <> 'unbilled' then
    perform private.fail('already_billed', format('That %s is already on another invoice or report.', label));
  end if;
  if new.report_id is not null and new.report_id is distinct from old.report_id and old.billing_status <> 'unbilled' then
    perform private.fail('already_billed', format('That %s is already on another invoice or report.', label));
  end if;
  if new.billing_status <> 'unbilled'
     and ((old.invoice_id is not null and new.invoice_id is distinct from old.invoice_id)
       or (old.report_id is not null and new.report_id is distinct from old.report_id)) then
    perform private.fail('billing_fields', format('A %s leaving its document must go back to unbilled.', label));
  end if;

  -- The lock itself.
  if old.billing_status <> 'unbilled'
     and not (private.changed_keys(to_jsonb(old), to_jsonb(new)) <@ allowed) then
    perform private.fail('billing_locked',
      format('This %s is %s; its details are locked.', label, old.billing_status),
      'Void the invoice or report it is on (or mark it unpaid) to edit it.');
  end if;

  return new;
end;
$$;

create trigger punches_billing_guard before insert or update or delete on public.punches
  for each row execute function private.item_guard();
create trigger expenses_billing_guard before insert or update or delete on public.expenses
  for each row execute function private.item_guard();

-- Breaks change a punch's hours, so they share its lock.
create or replace function private.break_guard() returns trigger
language plpgsql
as $$
declare
  pid uuid := coalesce(new.punch_id, old.punch_id);
  status text;
begin
  if private.importing() then
    return coalesce(new, old);
  end if;
  select p.billing_status into status from public.punches p where p.id = pid;
  if status is null then
    return coalesce(new, old); -- the punch itself is being deleted
  end if;
  if status <> 'unbilled' then
    perform private.fail('billing_locked', format('This punch is %s; its breaks are locked.', status),
      'Void the invoice or report it is on (or mark it unpaid) to edit it.');
  end if;
  if tg_op = 'UPDATE' and new.punch_id <> old.punch_id then
    perform private.fail('invalid', 'A break can''t move to another punch.');
  end if;
  if tg_op = 'INSERT' and (select count(*) from public.breaks b where b.punch_id = pid) >= 100 then
    perform private.fail('too_many_breaks', 'A punch can hold at most 100 breaks.');
  end if;
  return coalesce(new, old);
end;
$$;

create trigger breaks_billing_guard before insert or update or delete on public.breaks
  for each row execute function private.break_guard();

-- ---------------------------------------------------------------------------
-- Lines: adding one claims its punch or expense, removing it releases it.
-- ---------------------------------------------------------------------------

create or replace function private.line_guard() returns trigger
language plpgsql
as $$
declare
  is_invoice boolean := tg_table_name = 'invoice_lines';
  doc_col text := case when tg_table_name = 'invoice_lines' then 'invoice_id' else 'report_id' end;
  doc_id uuid;
  doc_status text;
  changed text[];
begin
  if private.importing() then
    return coalesce(new, old);
  end if;
  doc_id := coalesce(to_jsonb(new) ->> doc_col, to_jsonb(old) ->> doc_col)::uuid;
  if is_invoice then
    select i.status into doc_status from public.invoices i where i.id = doc_id;
  else
    select r.status into doc_status from public.work_reports r where r.id = doc_id;
  end if;
  if doc_status is null then
    return coalesce(new, old); -- the document itself is being deleted
  end if;
  if tg_op = 'UPDATE' then
    changed := private.changed_keys(to_jsonb(old), to_jsonb(new));
    -- A punch or expense deleted after its document was voided nulls the
    -- reference; that touches no money.
    if changed <@ array['punch_id', 'expense_id', 'updated_at'] and new.punch_id is null and new.expense_id is null then
      return new;
    end if;
    if (to_jsonb(new) ->> doc_col) <> (to_jsonb(old) ->> doc_col) then
      perform private.fail('invalid', 'A line can''t move to another document.');
    end if;
  end if;
  if doc_status <> 'draft' then
    perform private.fail('document_locked',
      format('This %s is %s; its lines are locked.', case when is_invoice then 'invoice' else 'report' end, doc_status),
      'Void it and make a new one to change what it bills.');
  end if;
  return coalesce(new, old);
end;
$$;

create or replace function private.line_claims() returns trigger
language plpgsql
as $$
declare
  is_invoice boolean := tg_table_name = 'invoice_lines';
  doc_col text := case when tg_table_name = 'invoice_lines' then 'invoice_id' else 'report_id' end;
  old_doc uuid;
  new_doc uuid;
  need_job uuid;
  item record;
begin
  if private.importing() then
    return null;
  end if;
  if tg_op in ('UPDATE', 'DELETE') then
    old_doc := (to_jsonb(old) ->> doc_col)::uuid;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    new_doc := (to_jsonb(new) ->> doc_col)::uuid;
    if is_invoice then
      select i.job_id into need_job from public.invoices i where i.id = new_doc;
    else
      need_job := (to_jsonb(new) ->> 'job_id')::uuid;
    end if;
  end if;

  perform private.cascade(true);

  -- Release what the old line held, if this change dropped it.
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and old.punch_id is distinct from new.punch_id) then
    if old.punch_id is not null then
      update public.punches set billing_status = 'unbilled', invoice_id = null, report_id = null
       where id = old.punch_id
         and ((is_invoice and invoice_id = old_doc) or (not is_invoice and report_id = old_doc));
    end if;
  end if;
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and old.expense_id is distinct from new.expense_id) then
    if old.expense_id is not null then
      update public.expenses set billing_status = 'unbilled', invoice_id = null, report_id = null
       where id = old.expense_id
         and ((is_invoice and invoice_id = old_doc) or (not is_invoice and report_id = old_doc));
    end if;
  end if;

  -- Claim what the new line points at.
  if tg_op = 'INSERT' or (tg_op = 'UPDATE' and old.punch_id is distinct from new.punch_id) then
    if new.punch_id is not null then
      select p.job_id, p.end_at, p.billing_status, p.invoice_id, p.report_id into item
        from public.punches p where p.id = new.punch_id and p.company_id = new.company_id for update;
      if not found then
        perform private.fail('not_found', 'That punch doesn''t exist.');
      end if;
      if item.job_id is distinct from need_job then
        perform private.fail('wrong_job', 'That punch belongs to a different job.');
      end if;
      if item.end_at is null then
        perform private.fail('punch_open', 'That punch is still running; clock out before billing it.');
      end if;
      if item.billing_status <> 'unbilled'
         and not (is_invoice and item.invoice_id = new_doc) and not (not is_invoice and item.report_id = new_doc) then
        perform private.fail('already_billed', 'That punch is already on another invoice or report, or marked paid.');
      end if;
      if is_invoice then
        update public.punches set billing_status = 'billed', invoice_id = new_doc where id = new.punch_id;
      else
        update public.punches set billing_status = 'billed', report_id = new_doc where id = new.punch_id;
      end if;
    end if;
  end if;
  if tg_op = 'INSERT' or (tg_op = 'UPDATE' and old.expense_id is distinct from new.expense_id) then
    if new.expense_id is not null then
      select e.job_id, e.billing_status, e.invoice_id, e.report_id into item
        from public.expenses e where e.id = new.expense_id and e.company_id = new.company_id for update;
      if not found then
        perform private.fail('not_found', 'That expense doesn''t exist.');
      end if;
      if item.job_id is distinct from need_job then
        perform private.fail('wrong_job', 'That expense belongs to a different job.');
      end if;
      if item.billing_status <> 'unbilled'
         and not (is_invoice and item.invoice_id = new_doc) and not (not is_invoice and item.report_id = new_doc) then
        perform private.fail('already_billed', 'That expense is already on another invoice or report, or marked paid.');
      end if;
      if is_invoice then
        update public.expenses set billing_status = 'billed', invoice_id = new_doc where id = new.expense_id;
      else
        update public.expenses set billing_status = 'billed', report_id = new_doc where id = new.expense_id;
      end if;
    end if;
  end if;

  perform private.cascade(false);
  return null;
end;
$$;

create trigger invoice_lines_guard before insert or update or delete on public.invoice_lines
  for each row execute function private.line_guard();
create trigger invoice_lines_claims after insert or update or delete on public.invoice_lines
  for each row execute function private.line_claims();
create trigger work_report_lines_guard before insert or update or delete on public.work_report_lines
  for each row execute function private.line_guard();
create trigger work_report_lines_claims after insert or update or delete on public.work_report_lines
  for each row execute function private.line_claims();

-- ---------------------------------------------------------------------------
-- Documents: status transitions, numbering, and carrying items along.
-- ---------------------------------------------------------------------------

create or replace function private.claim_invoice_number(cid uuid) returns int
language sql security definer set search_path = ''
as $$
  update public.companies set invoice_sequence = invoice_sequence + 1 where id = cid returning invoice_sequence
$$;
-- Reachable only from the invoice trigger: the private schema is not exposed
-- over the API.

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
  editable text[] := array['status', 'paid_at', 'voided_at', 'due_date', 'notes', 'show_payment_methods', 'photo_paths', 'updated_at'];
begin
  if private.importing() then
    return coalesce(new, old);
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'draft' then
      perform private.fail('invalid', format('A new %s starts as a draft.', noun), format('Create it, add lines, then issue it.'));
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

create or replace function private.document_carry() returns trigger
language plpgsql
as $$
declare
  is_invoice boolean := tg_table_name = 'invoices';
  issued text := case when tg_table_name = 'invoices' then 'sent' else 'issued' end;
begin
  if private.importing() or new.status is not distinct from old.status then
    return null;
  end if;
  perform private.cascade(true);
  if new.status = 'paid' then
    if is_invoice then
      update public.punches set billing_status = 'paid' where invoice_id = new.id;
      update public.expenses set billing_status = 'paid' where invoice_id = new.id;
    else
      update public.punches set billing_status = 'paid' where report_id = new.id;
      update public.expenses set billing_status = 'paid' where report_id = new.id;
    end if;
  elsif old.status = 'paid' and new.status = issued then
    if is_invoice then
      update public.punches set billing_status = 'billed' where invoice_id = new.id;
      update public.expenses set billing_status = 'billed' where invoice_id = new.id;
    else
      update public.punches set billing_status = 'billed' where report_id = new.id;
      update public.expenses set billing_status = 'billed' where report_id = new.id;
    end if;
  elsif new.status = 'void' then
    if is_invoice then
      update public.punches set billing_status = 'unbilled', invoice_id = null where invoice_id = new.id;
      update public.expenses set billing_status = 'unbilled', invoice_id = null where invoice_id = new.id;
    else
      update public.punches set billing_status = 'unbilled', report_id = null where report_id = new.id;
      update public.expenses set billing_status = 'unbilled', report_id = null where report_id = new.id;
    end if;
  end if;
  perform private.cascade(false);
  return null;
end;
$$;

create trigger invoices_guard before insert or update or delete on public.invoices
  for each row execute function private.document_guard();
create trigger invoices_carry after update on public.invoices
  for each row execute function private.document_carry();
create trigger work_reports_guard before insert or update or delete on public.work_reports
  for each row execute function private.document_guard();
create trigger work_reports_carry after update on public.work_reports
  for each row execute function private.document_carry();
