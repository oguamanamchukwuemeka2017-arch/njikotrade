CREATE UNIQUE INDEX IF NOT EXISTS device_bonus_claims_fingerprint_key ON public.device_bonus_claims (fingerprint);

DROP FUNCTION IF EXISTS public.grant_signup_bonus(uuid, text, text, integer);

CREATE OR REPLACE FUNCTION public.grant_signup_bonus(_user_id uuid, _fingerprint text, _ip_hash text, _amount integer, _legacy_fingerprint text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _claimed boolean;
  _bal integer;
BEGIN
  IF _user_id IS NULL OR _fingerprint IS NULL OR length(_fingerprint) < 16 THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'invalid_request');
  END IF;

  SELECT signup_bonus_claimed INTO _claimed FROM public.profiles WHERE id = _user_id FOR UPDATE;
  IF _claimed IS NULL THEN RETURN jsonb_build_object('granted', false, 'reason', 'no_profile'); END IF;
  IF _claimed THEN RETURN jsonb_build_object('granted', false, 'reason', 'already_claimed'); END IF;

  -- Hard device gate: the raw fingerprint hash (and any legacy hash for the
  -- same physical device) is looked up in the claims table itself, so clearing
  -- local storage or using a private window cannot bypass it.
  IF EXISTS (
    SELECT 1 FROM public.device_bonus_claims
    WHERE fingerprint = _fingerprint
       OR (_legacy_fingerprint IS NOT NULL AND fingerprint = _legacy_fingerprint)
  ) THEN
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
  VALUES (_fingerprint, _ip_hash, _user_id, _amount)
  ON CONFLICT (fingerprint) DO NOTHING;

  IF NOT FOUND THEN
    UPDATE public.profiles SET signup_bonus_claimed = true WHERE id = _user_id;
    RETURN jsonb_build_object('granted', false, 'reason', 'device_already_claimed');
  END IF;

  IF _legacy_fingerprint IS NOT NULL AND _legacy_fingerprint <> _fingerprint THEN
    INSERT INTO public.device_bonus_claims (fingerprint, ip_hash, user_id, amount)
    VALUES (_legacy_fingerprint, _ip_hash, _user_id, 0)
    ON CONFLICT (fingerprint) DO NOTHING;
  END IF;

  UPDATE public.profiles
    SET credits = credits + _amount, signup_bonus_claimed = true
    WHERE id = _user_id
    RETURNING credits INTO _bal;

  INSERT INTO public.credit_transactions (user_id, type, amount, description)
  VALUES (_user_id, 'signup_bonus', _amount, 'Welcome bonus');

  RETURN jsonb_build_object('granted', true, 'balance', _bal, 'amount', _amount);
END;
$function$;

REVOKE ALL ON FUNCTION public.grant_signup_bonus(uuid, text, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_signup_bonus(uuid, text, text, integer, text) TO service_role;