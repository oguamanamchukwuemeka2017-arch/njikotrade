ALTER TABLE public.platform_settings
  ADD COLUMN IF NOT EXISTS support_whatsapp_url text,
  ADD COLUMN IF NOT EXISTS support_telegram_url text;

CREATE OR REPLACE FUNCTION public.award_social_task(_user_id uuid, _platform text, _fingerprint text, _legacy_fingerprint text, _verified boolean)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  _bundle integer := 6;
  _steps integer;
  _bal integer;
BEGIN
  IF _user_id IS NULL OR _fingerprint IS NULL OR length(_fingerprint) < 16 THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'invalid_request');
  END IF;
  IF _platform NOT IN ('youtube','instagram','twitter','tiktok') THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'invalid_platform');
  END IF;
  IF EXISTS (SELECT 1 FROM public.social_task_claims WHERE platform = 'bundle' AND user_id = _user_id) THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'already_claimed');
  END IF;
  IF EXISTS (SELECT 1 FROM public.social_task_claims WHERE platform = 'bundle'
     AND (fingerprint = _fingerprint OR (_legacy_fingerprint IS NOT NULL AND fingerprint = _legacy_fingerprint))) THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'device_already_claimed');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.social_task_claims WHERE user_id = _user_id AND platform = _platform) THEN
    IF EXISTS (SELECT 1 FROM public.social_task_claims WHERE platform = _platform
       AND (fingerprint = _fingerprint OR (_legacy_fingerprint IS NOT NULL AND fingerprint = _legacy_fingerprint))) THEN
      RETURN jsonb_build_object('granted', false, 'reason', 'device_already_claimed');
    END IF;
    INSERT INTO public.social_task_claims (user_id, platform, fingerprint, amount, verified)
    VALUES (_user_id, _platform, _fingerprint, 0, COALESCE(_verified, false)) ON CONFLICT DO NOTHING;
  END IF;

  -- YouTube temporarily not required: Instagram, X and TikTok complete the bundle.
  SELECT count(*) INTO _steps FROM public.social_task_claims
  WHERE user_id = _user_id AND platform IN ('instagram','twitter','tiktok');
  IF _steps < 3 THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'steps_pending', 'steps', _steps);
  END IF;

  INSERT INTO public.social_task_claims (user_id, platform, fingerprint, amount, verified)
  VALUES (_user_id, 'bundle', _fingerprint, _bundle, true) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'device_already_claimed');
  END IF;
  UPDATE public.profiles SET credits = credits + _bundle WHERE id = _user_id RETURNING credits INTO _bal;
  IF _bal IS NULL THEN RAISE EXCEPTION 'user_not_found'; END IF;
  INSERT INTO public.credit_transactions (user_id, type, amount, description)
  VALUES (_user_id, 'social_task', _bundle, 'Follow & Earn bundle complete');
  RETURN jsonb_build_object('granted', true, 'amount', _bundle, 'balance', _bal);
END;
$function$;

-- Pay users who already finished all three self-reported steps.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.user_id, min(c.fingerprint) AS fp
    FROM public.social_task_claims c
    WHERE c.platform IN ('instagram','twitter','tiktok')
      AND NOT EXISTS (SELECT 1 FROM public.social_task_claims b WHERE b.platform='bundle' AND b.user_id=c.user_id)
    GROUP BY c.user_id
    HAVING count(DISTINCT c.platform) = 3
  LOOP
    IF NOT EXISTS (SELECT 1 FROM public.social_task_claims WHERE platform='bundle' AND fingerprint=r.fp) THEN
      INSERT INTO public.social_task_claims (user_id, platform, fingerprint, amount, verified)
      VALUES (r.user_id, 'bundle', r.fp, 6, true) ON CONFLICT DO NOTHING;
      IF FOUND THEN
        UPDATE public.profiles SET credits = credits + 6 WHERE id = r.user_id;
        INSERT INTO public.credit_transactions (user_id, type, amount, description)
        VALUES (r.user_id, 'social_task', 6, 'Follow & Earn bundle complete');
      END IF;
    END IF;
  END LOOP;
END $$;