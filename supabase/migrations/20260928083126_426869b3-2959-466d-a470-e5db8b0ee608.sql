CREATE OR REPLACE FUNCTION public.post_ad_unlock_limit(_day date, _tz_offset_min integer)
 RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$ select 3 $$;

CREATE OR REPLACE FUNCTION public.grant_ad_unlock()
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
declare s record; today date := (now() at time zone 'utc')::date; granted integer; lim integer;
begin
  select * into s from public.monetization_settings where id;
  if not coalesce(s.gate_enabled, false) then
    return jsonb_build_object('ok', false, 'reason', 'gate_disabled');
  end if;
  lim := least(coalesce(s.daily_ad_unlocks,0), 2);
  insert into public.daily_scan_usage (user_id, day) values (auth.uid(), today)
  on conflict (user_id, day) do nothing;
  select ad_unlocks into granted from public.daily_scan_usage
  where user_id = auth.uid() and day = today for update;
  if coalesce(granted,0) >= lim then
    return jsonb_build_object('ok', false, 'reason', 'ad_limit_reached');
  end if;
  update public.daily_scan_usage set ad_unlocks = ad_unlocks + 1, updated_at = now()
  where user_id = auth.uid() and day = today;
  return jsonb_build_object('ok', true, 'ad_unlocks', coalesce(granted,0) + 1);
end;
$function$;

UPDATE public.monetization_settings SET daily_ad_unlocks = 2 WHERE id;