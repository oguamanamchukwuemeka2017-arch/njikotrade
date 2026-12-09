-- 1. In-app notifications
CREATE TABLE public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  type text NOT NULL,
  trade_id uuid REFERENCES public.trades(id) ON DELETE CASCADE,
  title text NOT NULL,
  body text NOT NULL,
  url text NOT NULL DEFAULT '/',
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, UPDATE ON public.notifications TO authenticated;
GRANT ALL ON public.notifications TO service_role;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY "notifications select own" ON public.notifications FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE POLICY "notifications update own" ON public.notifications FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE INDEX notifications_user_unread_idx ON public.notifications (user_id, read_at, created_at DESC);

-- 2. Signup bonus anti-abuse
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS signup_bonus_claimed boolean NOT NULL DEFAULT false;
UPDATE public.profiles SET signup_bonus_claimed = true;
ALTER TABLE public.profiles ALTER COLUMN credits SET DEFAULT 0;

CREATE TABLE public.device_bonus_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fingerprint text NOT NULL,
  ip_hash text,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  amount integer NOT NULL DEFAULT 500,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX device_bonus_claims_fingerprint_key ON public.device_bonus_claims (fingerprint);
CREATE INDEX device_bonus_claims_ip_idx ON public.device_bonus_claims (ip_hash);
GRANT ALL ON public.device_bonus_claims TO service_role;
ALTER TABLE public.device_bonus_claims ENABLE ROW LEVEL SECURITY;
CREATE POLICY "device claims no client access" ON public.device_bonus_claims AS RESTRICTIVE FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);

-- 3. New users start with zero credits; the bonus is claimed per-device instead
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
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

  INSERT INTO public.profiles (id, handle, display_name, avatar_url, credits, signup_bonus_claimed)
  VALUES (
    NEW.id,
    final_handle,
    COALESCE(NEW.raw_user_meta_data->>'display_name', NEW.raw_user_meta_data->>'full_name'),
    NEW.raw_user_meta_data->>'avatar_url',
    0,
    false
  );

  RETURN NEW;
END;
$function$;

-- 4. Grant the welcome bonus at most once per device
CREATE OR REPLACE FUNCTION public.grant_signup_bonus(_user_id uuid, _fingerprint text, _ip_hash text, _amount integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _claimed boolean;
  _bal integer;
BEGIN
  IF _user_id IS NULL OR _fingerprint IS NULL OR length(_fingerprint) < 8 THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'invalid_request');
  END IF;

  SELECT signup_bonus_claimed INTO _claimed FROM public.profiles WHERE id = _user_id FOR UPDATE;
  IF _claimed IS NULL THEN RETURN jsonb_build_object('granted', false, 'reason', 'no_profile'); END IF;
  IF _claimed THEN RETURN jsonb_build_object('granted', false, 'reason', 'already_claimed'); END IF;

  IF EXISTS (SELECT 1 FROM public.device_bonus_claims WHERE fingerprint = _fingerprint) THEN
    UPDATE public.profiles SET signup_bonus_claimed = true WHERE id = _user_id;
    RETURN jsonb_build_object('granted', false, 'reason', 'device_already_claimed');
  END IF;

  IF _ip_hash IS NOT NULL AND (
      SELECT count(*) FROM public.device_bonus_claims
      WHERE ip_hash = _ip_hash AND created_at > now() - interval '24 hours'
     ) >= 3 THEN
    UPDATE public.profiles SET signup_bonus_claimed = true WHERE id = _user_id;
    RETURN jsonb_build_object('granted', false, 'reason', 'ip_limit');
  END IF;

  INSERT INTO public.device_bonus_claims (fingerprint, ip_hash, user_id, amount)
  VALUES (_fingerprint, _ip_hash, _user_id, _amount);

  UPDATE public.profiles
    SET credits = credits + _amount, signup_bonus_claimed = true
    WHERE id = _user_id
    RETURNING credits INTO _bal;

  INSERT INTO public.credit_transactions (user_id, type, amount, description)
  VALUES (_user_id, 'signup_bonus', _amount, 'Welcome bonus');

  RETURN jsonb_build_object('granted', true, 'balance', _bal, 'amount', _amount);
END;
$function$;

REVOKE ALL ON FUNCTION public.grant_signup_bonus(uuid, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_signup_bonus(uuid, text, text, integer) TO service_role;