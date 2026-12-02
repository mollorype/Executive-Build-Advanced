-- Resolve a typed name and post its shift debt in one transaction.
create or replace function public.record_daily_app_named_debt_entry(
  p_name text,
  p_amount numeric,
  p_transaction_number text,
  p_note text,
  p_date timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := btrim(coalesce(p_name, ''));
  v_ids uuid[];
  v_profile uuid;
begin
  if coalesce(public.chat_role_of(auth.uid()), '') not in ('staff', 'ceo') then
    raise exception 'STM Daily staff access required' using errcode = '42501';
  end if;
  if length(v_name) not between 1 and 120
      or p_amount is null or p_amount <= 0 or p_amount::text in ('NaN', 'Infinity')
      or p_transaction_number is null
      or p_transaction_number !~ '^TXN-[0-9]{8}-[0-9a-f-]{36}$' then
    raise exception 'Invalid named debt entry' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('daily-debt-entry:' || p_transaction_number, 0));
  if exists (
    select 1 from public.debt_transactions
    where source = 'daily_app' and transaction_number = p_transaction_number
  ) or exists (
    select 1 from public.employee_salary_items
    where source = 'daily_app' and transaction_number = p_transaction_number
  ) then
    return true;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('daily-debt-name:' || lower(v_name), 0));
  select array_agg(id) into v_ids
  from (
    select id from public.debt_profiles
    where lower(btrim(name)) = lower(v_name)
    limit 2
  ) matches;
  if cardinality(v_ids) > 1 then
    raise exception 'Multiple debt profiles match this name' using errcode = '21000';
  end if;
  v_profile := v_ids[1];
  if v_profile is null then
    insert into public.debt_profiles (name, relation, date, current_balance)
    values (v_name, 'Other', (coalesce(p_date, now()) at time zone 'Asia/Yangon')::date, 0)
    returning id into v_profile;
  end if;

  if not public.record_daily_app_debt_entry(v_profile, p_amount, p_transaction_number, left(p_note, 300), p_date) then
    raise exception 'Could not post named debt entry';
  end if;
  return true;
end;
$$;
revoke all on function public.record_daily_app_named_debt_entry(text, numeric, text, text, timestamptz) from public, anon;
grant execute on function public.record_daily_app_named_debt_entry(text, numeric, text, text, timestamptz) to authenticated;
