-- The web desk checks an export against the company's own totals. company_summary
-- is service-only, so the owner gets this wrapper: the same value, but only for
-- someone signed in directly at the money level (the rule create_pairing_token
-- uses). An agent never can.
create or replace function public.owner_company_summary(p_company uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null or private.client_id() is not null or private.access_level(p_company) <> 'money' then
    raise exception 'not_allowed'
      using detail = 'Only the owner, signed in directly, can read the company summary. An agent never can.', errcode = '42501';
  end if;
  return public.company_summary(p_company);
end;
$$;
revoke execute on function public.owner_company_summary(uuid) from public, anon;
grant execute on function public.owner_company_summary(uuid) to authenticated;
