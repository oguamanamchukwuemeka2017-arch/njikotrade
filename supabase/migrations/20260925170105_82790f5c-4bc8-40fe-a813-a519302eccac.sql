ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS last_daily_free_on date;

CREATE TABLE public.app_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  event text NOT NULL,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON public.app_events TO authenticated;
GRANT ALL ON public.app_events TO service_role;
ALTER TABLE public.app_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users log own events" ON public.app_events FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id AND event IN ('view_pricing','checkout_initiated','purchase_completed','purchase_failed','demo_scan'));
CREATE POLICY "Admins read events" ON public.app_events FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));
CREATE INDEX app_events_event_idx ON public.app_events(event, user_id);

CREATE OR REPLACE FUNCTION public.consume_free_scan()
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE _uid uuid := auth.uid(); _rem integer;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  UPDATE public.profiles SET free_scans_remaining = free_scans_remaining - 1
    WHERE id = _uid AND free_scans_remaining > 0
    RETURNING free_scans_remaining INTO _rem;
  IF _rem IS NULL THEN RETURN -1; END IF;
  INSERT INTO public.credit_transactions (user_id, type, amount, description)
    VALUES (_uid, 'free_scan', 0, 'Free scan (' || _rem::text || ' left)');
  RETURN _rem;
END; $$;

CREATE OR REPLACE FUNCTION public.admin_reset_free_scans(_user_id uuid, _count integer DEFAULT 3)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE _rem integer;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF _count IS NULL OR _count < 0 OR _count > 100 THEN RAISE EXCEPTION 'invalid_count'; END IF;
  UPDATE public.profiles
    SET free_scans_remaining = _count, free_scans_expires_at = NULL,
        onboarding_ad_scans_used = 0,
        onboarding_ad_scans_allowed = greatest(onboarding_ad_scans_allowed, _count)
    WHERE id = _user_id RETURNING free_scans_remaining INTO _rem;
  IF _rem IS NULL THEN RAISE EXCEPTION 'user_not_found'; END IF;
  RETURN _rem;
END; $$;

CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE base_handle TEXT; final_handle TEXT; suffix INT := 0;
BEGIN
  base_handle := lower(regexp_replace(
    COALESCE(NEW.raw_user_meta_data->>'handle', NEW.raw_user_meta_data->>'display_name',
             split_part(NEW.email, '@', 1), 'trader'), '[^a-z0-9_]', '', 'g'));
  IF base_handle = '' OR base_handle IS NULL THEN base_handle := 'trader'; END IF;
  final_handle := base_handle;
  WHILE EXISTS(SELECT 1 FROM public.profiles WHERE handle = final_handle) LOOP
    suffix := suffix + 1; final_handle := base_handle || suffix::text;
  END LOOP;
  INSERT INTO public.profiles (id, handle, display_name, avatar_url, credits, signup_bonus_claimed,
                               free_scans_remaining, free_scans_expires_at)
  VALUES (NEW.id, final_handle,
    COALESCE(NEW.raw_user_meta_data->>'display_name', NEW.raw_user_meta_data->>'full_name'),
    NEW.raw_user_meta_data->>'avatar_url', 0, false, 3, NULL);
  RETURN NEW;
END; $$;

-- Daily refill: 1 non-stackable free scan per UTC day when the user is out of credits.
CREATE OR REPLACE FUNCTION public.claim_daily_free_scan()
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE _uid uuid := auth.uid(); _today date := (now() AT TIME ZONE 'utc')::date; _p record; _granted boolean := false;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  UPDATE public.profiles SET free_scans_remaining = 1, last_daily_free_on = _today
    WHERE id = _uid AND credits <= 0 AND free_scans_remaining <= 0
      AND (last_daily_free_on IS NULL OR last_daily_free_on < _today)
    RETURNING true INTO _granted;
  SELECT free_scans_remaining, credits INTO _p FROM public.profiles WHERE id = _uid;
  RETURN jsonb_build_object('granted', coalesce(_granted,false), 'remaining', _p.free_scans_remaining,
    'next_at', ((_today + 1)::timestamp AT TIME ZONE 'utc'));
END; $$;
GRANT EXECUTE ON FUNCTION public.claim_daily_free_scan() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_dropoff_funnel()
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE r jsonb;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  SELECT jsonb_build_object(
    'registered', (SELECT count(*) FROM public.profiles),
    'tried', (SELECT count(DISTINCT u) FROM (
        SELECT user_id u FROM public.trades WHERE source <> 'manual'
        UNION SELECT user_id FROM public.app_events WHERE event = 'demo_scan') x),
    'two_plus', (SELECT count(*) FROM (SELECT user_id FROM public.trades WHERE source <> 'manual'
        GROUP BY user_id HAVING count(*) >= 2) y),
    'visited_pricing', (SELECT count(DISTINCT user_id) FROM public.app_events WHERE event = 'view_pricing'),
    'checkout', (SELECT count(DISTINCT user_id) FROM public.app_events WHERE event = 'checkout_initiated'),
    'failed', (SELECT count(DISTINCT user_id) FROM public.app_events WHERE event = 'purchase_failed'),
    'paid', (SELECT count(DISTINCT user_id) FROM public.credit_transactions WHERE type = 'topup')
  ) INTO r;
  RETURN r;
END; $$;
GRANT EXECUTE ON FUNCTION public.admin_dropoff_funnel() TO authenticated;