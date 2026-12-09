create or replace function public.consume_ad_scan()
returns jsonb language plpgsql security definer set search_path = public as $$
declare s record; today date := (now() at time zone 'utc')::date; granted integer;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  select * into s from public.monetization_settings where id;
  insert into public.daily_scan_usage (user_id, day) values (auth.uid(), today)
  on conflict (user_id, day) do nothing;
  select ad_unlocks into granted from public.daily_scan_usage
  where user_id = auth.uid() and day = today for update;
  if coalesce(granted,0) >= coalesce(s.daily_ad_unlocks,0) then
    raise exception 'ad_limit_reached';
  end if;
  update public.daily_scan_usage set ad_unlocks = ad_unlocks + 1, updated_at = now()
  where user_id = auth.uid() and day = today;
  return jsonb_build_object('ok', true, 'ad_unlocks', coalesce(granted,0) + 1);
end; $$;
revoke all on function public.consume_ad_scan() from public, anon;
grant execute on function public.consume_ad_scan() to authenticated;

create or replace function public.restore_ad_scan(_user_id uuid)
returns void language sql security definer set search_path = public as $$
  update public.daily_scan_usage set ad_unlocks = greatest(ad_unlocks - 1, 0), updated_at = now()
  where user_id = _user_id and day = (now() at time zone 'utc')::date;
$$;
revoke all on function public.restore_ad_scan(uuid) from public, anon, authenticated;
grant execute on function public.restore_ad_scan(uuid) to service_role;