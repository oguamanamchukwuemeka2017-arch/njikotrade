ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS free_scans_expires_at timestamptz;

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  base_handle TEXT;
  final_handle TEXT;
  suffix INT := 0;
BEGIN
  base_handle := lower(regexp_replace(
    COALESCE(NEW.raw_user_meta_data->>'handle',
             NEW.raw_user_meta_data->>'display_name',
             split_part(NEW.email, '@', 1),
             'trader'),
    '[^a-z0-9_]', '', 'g'));
  IF base_handle = '' OR base_handle IS NULL THEN base_handle := 'trader'; END IF;
  final_handle := base_handle;
  WHILE EXISTS(SELECT 1 FROM public.profiles WHERE handle = final_handle) LOOP
    suffix := suffix + 1;
    final_handle := base_handle || suffix::text;
  END LOOP;

  INSERT INTO public.profiles (id, handle, display_name, avatar_url, credits, signup_bonus_claimed,
                               free_scans_remaining, free_scans_expires_at)
  VALUES (
    NEW.id,
    final_handle,
    COALESCE(NEW.raw_user_meta_data->>'display_name', NEW.raw_user_meta_data->>'full_name'),
    NEW.raw_user_meta_data->>'avatar_url',
    0,
    false,
    3,
    now() + interval '48 hours'
  );

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.consume_free_scan()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE
  _uid uuid := auth.uid();
  _rem integer;
  _exp timestamptz;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;

  SELECT free_scans_expires_at INTO _exp FROM public.profiles WHERE id = _uid;
  IF _exp IS NOT NULL AND _exp <= now() THEN
    UPDATE public.profiles SET free_scans_remaining = 0
      WHERE id = _uid AND free_scans_remaining > 0;
    RETURN -1;
  END IF;

  UPDATE public.profiles SET free_scans_remaining = free_scans_remaining - 1
    WHERE id = _uid AND free_scans_remaining > 0
    RETURNING free_scans_remaining INTO _rem;
  IF _rem IS NULL THEN RETURN -1; END IF;
  INSERT INTO public.credit_transactions (user_id, type, amount, description)
    VALUES (_uid, 'free_scan', 0, 'Welcome free scan (' || _rem::text || ' left)');
  RETURN _rem;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_reset_free_scans(_user_id uuid, _count integer DEFAULT 3)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE _rem integer;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF _count IS NULL OR _count < 0 OR _count > 100 THEN RAISE EXCEPTION 'invalid_count'; END IF;

  UPDATE public.profiles
    SET free_scans_remaining = _count,
        free_scans_expires_at = now() + interval '48 hours',
        onboarding_ad_scans_used = 0,
        onboarding_ad_scans_allowed = greatest(onboarding_ad_scans_allowed, _count)
    WHERE id = _user_id
    RETURNING free_scans_remaining INTO _rem;
  IF _rem IS NULL THEN RAISE EXCEPTION 'user_not_found'; END IF;
  RETURN _rem;
END;
$function$;

CREATE OR REPLACE FUNCTION public.claim_post_ad_unlock(_trade_id uuid, _day date, _tz_offset_min integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
declare _uid uuid := auth.uid(); _lim integer; _used integer; _owner uuid; _d date := _day;
        _score integer; _wr numeric; _settled integer;
begin
  if _uid is null then raise exception 'not_authenticated'; end if;
  if _d is null or _d < ((now() at time zone 'utc')::date - 1) or _d > ((now() at time zone 'utc')::date + 1) then
    _d := (now() at time zone 'utc')::date;
  end if;

  select user_id, score into _owner, _score from public.trades where id = _trade_id and shared = true;
  if _owner is null then raise exception 'trade_not_found'; end if;
  if _owner = _uid then raise exception 'cannot_unlock_own_trade'; end if;

  if exists (select 1 from public.trade_unlocks where user_id = _uid and trade_id = _trade_id) then
    return jsonb_build_object('ok', true, 'already', true);
  end if;

  select win_rate, settled_trades into _wr, _settled from public.profiles where id = _owner;
  if coalesce(_score, 0) >= 70 or (coalesce(_settled, 0) > 0 and coalesce(_wr, 0) >= 80) then
    return jsonb_build_object('ok', false, 'reason', 'credits_only');
  end if;

  _lim := public.post_ad_unlock_limit(_d, _tz_offset_min);
  insert into public.daily_unlock_usage (user_id, day) values (_uid, _d)
    on conflict (user_id, day) do nothing;
  select ad_unlocks into _used from public.daily_unlock_usage
    where user_id = _uid and day = _d for update;
  if coalesce(_used, 0) >= _lim then
    return jsonb_build_object('ok', false, 'reason', 'ad_unlock_limit');
  end if;

  update public.daily_unlock_usage set ad_unlocks = ad_unlocks + 1, updated_at = now()
    where user_id = _uid and day = _d;
  insert into public.trade_unlocks (user_id, trade_id, cost) values (_uid, _trade_id, 0);
  insert into public.credit_transactions (user_id, type, amount, description, reference)
    values (_uid, 'ad_unlock', 0, 'Unlocked setup with a rewarded ad', _trade_id::text);

  return jsonb_build_object('ok', true, 'remaining', _lim - coalesce(_used, 0) - 1);
end;
$function$;