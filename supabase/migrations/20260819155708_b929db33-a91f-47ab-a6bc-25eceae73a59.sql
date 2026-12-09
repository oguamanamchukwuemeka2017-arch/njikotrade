-- Follow & Earn becomes an all-or-nothing bundle.
-- Step rows (platform = instagram/twitter/tiktok/youtube) carry amount 0.
-- A single 'bundle' row records the one-time 11 CR payout, and keeps the
-- existing per-device uniqueness guarantee via (fingerprint, platform).

CREATE OR REPLACE FUNCTION public.award_social_task(
  _user_id uuid,
  _platform text,
  _fingerprint text,
  _legacy_fingerprint text,
  _verified boolean
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _bundle integer := 11;
  _steps integer;
  _bal integer;
BEGIN
  IF _user_id IS NULL OR _fingerprint IS NULL OR length(_fingerprint) < 16 THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'invalid_request');
  END IF;
  IF _platform NOT IN ('youtube','instagram','twitter','tiktok') THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'invalid_platform');
  END IF;

  -- The bundle can only ever be paid once per account and once per device.
  IF EXISTS (SELECT 1 FROM public.social_task_claims
             WHERE platform = 'bundle' AND user_id = _user_id) THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'already_claimed');
  END IF;
  IF EXISTS (SELECT 1 FROM public.social_task_claims
             WHERE platform = 'bundle'
               AND (fingerprint = _fingerprint
                    OR (_legacy_fingerprint IS NOT NULL AND fingerprint = _legacy_fingerprint))) THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'device_already_claimed');
  END IF;

  -- Record the step (idempotent per user; device-unique per platform).
  IF NOT EXISTS (SELECT 1 FROM public.social_task_claims
                 WHERE user_id = _user_id AND platform = _platform) THEN
    IF EXISTS (
      SELECT 1 FROM public.social_task_claims
      WHERE platform = _platform
        AND (fingerprint = _fingerprint
             OR (_legacy_fingerprint IS NOT NULL AND fingerprint = _legacy_fingerprint))
    ) THEN
      RETURN jsonb_build_object('granted', false, 'reason', 'device_already_claimed');
    END IF;

    INSERT INTO public.social_task_claims (user_id, platform, fingerprint, amount, verified)
    VALUES (_user_id, _platform, _fingerprint, 0, COALESCE(_verified, false))
    ON CONFLICT DO NOTHING;
  END IF;

  SELECT count(*) INTO _steps FROM public.social_task_claims
  WHERE user_id = _user_id AND platform IN ('youtube','instagram','twitter','tiktok');

  -- YouTube is the final gate: nothing is paid until it is verified.
  IF _steps < 4 OR NOT EXISTS (
    SELECT 1 FROM public.social_task_claims
    WHERE user_id = _user_id AND platform = 'youtube' AND verified
  ) THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'steps_pending', 'steps', _steps);
  END IF;

  INSERT INTO public.social_task_claims (user_id, platform, fingerprint, amount, verified)
  VALUES (_user_id, 'bundle', _fingerprint, _bundle, true)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'device_already_claimed');
  END IF;

  UPDATE public.profiles SET credits = credits + _bundle WHERE id = _user_id
    RETURNING credits INTO _bal;
  IF _bal IS NULL THEN RAISE EXCEPTION 'user_not_found'; END IF;

  INSERT INTO public.credit_transactions (user_id, type, amount, description)
  VALUES (_user_id, 'social_task', _bundle, 'Follow & Earn bundle complete');

  RETURN jsonb_build_object('granted', true, 'amount', _bundle, 'balance', _bal);
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_social_task(
  _platform text,
  _fingerprint text,
  _legacy_fingerprint text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE _uid uuid := auth.uid();
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  -- YouTube is server-verified only; it can never be self-reported.
  IF _platform NOT IN ('instagram','twitter','tiktok') THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'invalid_platform');
  END IF;
  RETURN public.award_social_task(_uid, _platform, _fingerprint, _legacy_fingerprint, false);
END;
$$;