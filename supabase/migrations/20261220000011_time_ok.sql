-- When the owner confirmed a punch's times (Right on the web desk's review
-- page). A confirmation is about the times it was given for, so changing
-- either one clears it, whoever changes it.
--
-- Not in item_guard's allowed list, so it locks with the rest of a billed
-- punch.

alter table public.punches add column time_ok_at timestamptz;

create or replace function private.time_ok_reset() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if (new.start_at, new.end_at) is distinct from (old.start_at, old.end_at)
     and new.time_ok_at is not distinct from old.time_ok_at then
    new.time_ok_at := null;
  end if;
  return new;
end;
$$;

-- Named to run after punches_billing_guard (triggers fire in name order), so
-- the lock judges the change as it was asked for.
create trigger punches_time_ok before update on public.punches
  for each row execute function private.time_ok_reset();
