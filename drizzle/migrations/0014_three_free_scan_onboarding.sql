-- Phase 2: Three-Free-Scan Onboarding (Per-Device Eligibility)
-- Enforces one 3-free-scan onboarding allowance per eligible physical device,
-- preserves all existing accounts (including unclaimed legacy rows holding 3 free scans),
-- tracks recorded onboarding usage server-side, blocks scan #4 without paid entitlement,
-- and prevents client-side tampering or allowance resets.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS onboarding_free_scans_granted integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS onboarding_free_scans_used integer NOT NULL DEFAULT 0;

ALTER TABLE public.profiles
  ALTER COLUMN free_scans_remaining SET DEFAULT 0;

-- Non-destructive backfill for all existing accounts so:
-- 1) Existing accounts keep their exact remaining free scans and paid/credit balances.
-- 2) The 146 legacy accounts with signup_bonus_claimed = false and free_scans_remaining = 3
--    get onboarding_free_scans_granted recorded and signup_bonus_claimed = true, so
--    consuming scan 1 never triggers claim_onboarding_allowance to reset them back to 3.
UPDATE public.profiles p
SET
  onboarding_free_scans_granted = CASE
    WHEN COALESCE(p.free_scans_remaining, 0) > 0
      OR EXISTS (SELECT 1 FROM public.credit_transactions ct WHERE ct.user_id = p.id AND ct.type = 'free_scan')
    THEN GREATEST(LEAST(COALESCE(p.free_scans_remaining, 0), 100), 3)
    ELSE 0
  END,
  onboarding_free_scans_used = CASE
    WHEN COALESCE(p.free_scans_remaining, 0) > 0
      OR EXISTS (SELECT 1 FROM public.credit_transactions ct WHERE ct.user_id = p.id AND ct.type = 'free_scan')
    THEN GREATEST(
      GREATEST(LEAST(COALESCE(p.free_scans_remaining, 0), 100), 3) - LEAST(COALESCE(p.free_scans_remaining, 0), 100),
      0
    )
    ELSE 0
  END,
  signup_bonus_claimed = true
WHERE (
    p.onboarding_free_scans_granted = 0
    AND (
      COALESCE(p.free_scans_remaining, 0) > 0
      OR EXISTS (SELECT 1 FROM public.credit_transactions ct WHERE ct.user_id = p.id AND ct.type = 'free_scan')
    )
  )
  OR (p.signup_bonus_claimed = false AND COALESCE(p.free_scans_remaining, 0) > 0);

-- Freeze all balance, subscription, entitlement, quota, and stat fields against client REST updates.
CREATE OR REPLACE FUNCTION public.guard_subscription_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    NEW.subscription_credits := OLD.subscription_credits;
    NEW.subscription_plan := OLD.subscription_plan;
    NEW.subscription_daily_credits := OLD.subscription_daily_credits;
    NEW.subscription_expires_at := OLD.subscription_expires_at;
    NEW.subscription_next_refill_at := OLD.subscription_next_refill_at;
    NEW.wallet_usd := OLD.wallet_usd;
    NEW.credits := OLD.credits;
    NEW.purchased_credits := OLD.purchased_credits;
    NEW.free_scans_remaining := OLD.free_scans_remaining;
    NEW.free_scans_expires_at := OLD.free_scans_expires_at;
    NEW.last_daily_free_on := OLD.last_daily_free_on;
    NEW.signup_bonus_claimed := OLD.signup_bonus_claimed;
    NEW.onboarding_ad_scans_allowed := OLD.onboarding_ad_scans_allowed;
    NEW.onboarding_ad_scans_used := OLD.onboarding_ad_scans_used;
    NEW.onboarding_free_scans_granted := OLD.onboarding_free_scans_granted;
    NEW.onboarding_free_scans_used := OLD.onboarding_free_scans_used;
    NEW.referral_credits := OLD.referral_credits;
    NEW.referral_count := OLD.referral_count;
    NEW.referral_credits_earned := OLD.referral_credits_earned;
    NEW.creator_earnings_ngn := OLD.creator_earnings_ngn;
    NEW.creator_access_granted := OLD.creator_access_granted;
    NEW.payout_approved := OLD.payout_approved;
    NEW.settled_trades := OLD.settled_trades;
    NEW.win_rate := OLD.win_rate;
    NEW.roi := OLD.roi;
    NEW.max_drawdown := OLD.max_drawdown;
    NEW.followers_count := OLD.followers_count;
    NEW.following_count := OLD.following_count;
    NEW.unresolved_trades := OLD.unresolved_trades;
    NEW.win_streak := OLD.win_streak;
  END IF;
  RETURN NEW;
END $function$;

-- New accounts start with 0 free scans until claim_onboarding_allowance verifies device eligibility.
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
    COALESCE(NEW.raw_user_meta_data->>'handle', NEW.raw_user_meta_data->>'display_name',
             split_part(NEW.email, '@', 1), 'trader'), '[^a-z0-9_]', '', 'g'));
  IF base_handle = '' OR base_handle IS NULL THEN base_handle := 'trader'; END IF;
  final_handle := base_handle;
  WHILE EXISTS(SELECT 1 FROM public.profiles WHERE handle = final_handle) LOOP
    suffix := suffix + 1;
    final_handle := base_handle || suffix::text;
  END LOOP;
  INSERT INTO public.profiles (
    id, handle, display_name, avatar_url, credits, signup_bonus_claimed,
    free_scans_remaining, free_scans_expires_at,
    onboarding_free_scans_granted, onboarding_free_scans_used
  )
  VALUES (
    NEW.id, final_handle,
    COALESCE(NEW.raw_user_meta_data->>'display_name', NEW.raw_user_meta_data->>'full_name'),
    NEW.raw_user_meta_data->>'avatar_url', 0, false, 0, NULL, 0, 0
  );
  RETURN NEW;
END; $function$;

-- Drop the old 4-arg signature cleanly so no duplicate overload remains.
DROP FUNCTION IF EXISTS public.claim_onboarding_allowance(uuid, text, text, text);

-- Idempotent one-time 3-free-scan onboarding grant per eligible device (service_role only).
-- Primary control: device identifiers (_fingerprint, _legacy_fingerprint, _install_id).
-- _ip_hash is logged for abuse telemetry only; shared IPs do NOT deny separate devices.
CREATE OR REPLACE FUNCTION public.claim_onboarding_allowance(
  _user_id uuid,
  _fingerprint text,
  _ip_hash text,
  _legacy_fingerprint text DEFAULT NULL,
  _install_id text DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _claimed boolean;
  _granted integer;
  _used integer;
  _rem integer;
  _has_free_history boolean := false;
  _allowed integer := 3;
BEGIN
  IF _user_id IS NULL OR _fingerprint IS NULL OR length(_fingerprint) < 16 OR length(_fingerprint) > 256 THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'invalid_request');
  END IF;

  -- Serialize concurrent claims across any shared identifier (primary fingerprint, legacy hash, or install ID)
  -- in deterministic lock-key order so overlapping claims on the same physical device cannot race or deadlock.
  PERFORM pg_advisory_xact_lock(locked_keys.lock_key)
  FROM (
    SELECT DISTINCT hashtextextended('njiko_device_claim:' || k, 0) AS lock_key
    FROM unnest(ARRAY[
      _fingerprint,
      NULLIF(_legacy_fingerprint, ''),
      NULLIF(_install_id, '')
    ]) AS k
    WHERE k IS NOT NULL AND length(k) BETWEEN 16 AND 256
    ORDER BY lock_key ASC
  ) locked_keys;

  SELECT signup_bonus_claimed, onboarding_free_scans_granted, onboarding_free_scans_used, free_scans_remaining
  INTO _claimed, _granted, _used, _rem
  FROM public.profiles
  WHERE id = _user_id
  FOR UPDATE;

  IF _claimed IS NULL THEN
    RETURN jsonb_build_object('granted', false, 'reason', 'no_profile');
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.credit_transactions WHERE user_id = _user_id AND type = 'free_scan'
  ) INTO _has_free_history;

  -- Idempotency: an account that already claimed or already holds/used free onboarding scans
  -- must never receive a second allowance or reset its remaining count.
  IF _claimed OR COALESCE(_granted, 0) > 0 OR COALESCE(_used, 0) > 0 OR COALESCE(_rem, 0) > 0 OR _has_free_history THEN
    IF NOT _claimed THEN
      UPDATE public.profiles SET signup_bonus_claimed = true WHERE id = _user_id;
    END IF;
    RETURN jsonb_build_object('granted', false, 'reason', 'already_claimed', 'remaining', COALESCE(_rem, 0));
  END IF;

  -- Check whether any device identifier for this physical device has already claimed.
  IF EXISTS (
    SELECT 1 FROM public.device_bonus_claims
    WHERE fingerprint = _fingerprint
       OR (_legacy_fingerprint IS NOT NULL AND length(_legacy_fingerprint) BETWEEN 16 AND 256 AND fingerprint = _legacy_fingerprint)
       OR (_install_id IS NOT NULL AND length(_install_id) BETWEEN 16 AND 256 AND fingerprint = _install_id)
  ) THEN
    UPDATE public.profiles SET signup_bonus_claimed = true WHERE id = _user_id;
    RETURN jsonb_build_object('granted', false, 'reason', 'device_already_claimed', 'remaining', 0);
  END IF;

  -- Record all identifiers for this device atomically: if any key collides concurrently,
  -- PostgreSQL rolls back the entire INSERT subtransaction so no orphan keys remain.
  BEGIN
    INSERT INTO public.device_bonus_claims (fingerprint, ip_hash, user_id, amount)
    SELECT k, _ip_hash, _user_id, 0
    FROM (
      SELECT DISTINCT k
      FROM unnest(ARRAY[
        _fingerprint,
        NULLIF(_legacy_fingerprint, ''),
        NULLIF(_install_id, '')
      ]) AS k
      WHERE k IS NOT NULL AND length(k) BETWEEN 16 AND 256
    ) keys;
  EXCEPTION WHEN unique_violation THEN
    UPDATE public.profiles SET signup_bonus_claimed = true WHERE id = _user_id;
    RETURN jsonb_build_object('granted', false, 'reason', 'device_already_claimed', 'remaining', 0);
  END;

  UPDATE public.profiles
  SET signup_bonus_claimed = true,
      free_scans_remaining = _allowed,
      free_scans_expires_at = NULL,
      onboarding_free_scans_granted = _allowed,
      onboarding_free_scans_used = 0
  WHERE id = _user_id;

  RETURN jsonb_build_object('granted', true, 'allowed', _allowed, 'remaining', _allowed);
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_onboarding_allowance(uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_onboarding_allowance(uuid, text, text, text, text) TO service_role;

-- Atomic server-only consumption of one onboarding free scan (0 CR).
-- Strictly bounded by the recorded onboarding_free_scans_granted allowance (never inferred).
CREATE OR REPLACE FUNCTION public.consume_onboarding_free_scan(_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _rem integer;
  _used integer;
  _granted integer;
  _exp timestamptz;
  _limit integer;
BEGIN
  IF _user_id IS NULL THEN RAISE EXCEPTION 'missing_user'; END IF;

  SELECT free_scans_remaining, onboarding_free_scans_used, onboarding_free_scans_granted, free_scans_expires_at
  INTO _rem, _used, _granted, _exp
  FROM public.profiles
  WHERE id = _user_id
  FOR UPDATE;

  IF _rem IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'remaining', 0, 'used', 0, 'limit', 0);
  END IF;

  _limit := COALESCE(_granted, 0);

  IF _exp IS NOT NULL AND _exp <= now() THEN
    UPDATE public.profiles
    SET free_scans_remaining = 0
    WHERE id = _user_id AND free_scans_remaining > 0;
    RETURN jsonb_build_object('ok', false, 'remaining', 0, 'used', COALESCE(_used, 0), 'limit', _limit);
  END IF;

  IF _limit <= 0 OR COALESCE(_rem, 0) <= 0 OR COALESCE(_used, 0) >= _limit THEN
    RETURN jsonb_build_object('ok', false, 'remaining', 0, 'used', COALESCE(_used, 0), 'limit', _limit);
  END IF;

  UPDATE public.profiles
  SET free_scans_remaining = free_scans_remaining - 1,
      onboarding_free_scans_used = onboarding_free_scans_used + 1
  WHERE id = _user_id
    AND onboarding_free_scans_granted > 0
    AND free_scans_remaining > 0
    AND onboarding_free_scans_used < onboarding_free_scans_granted
  RETURNING free_scans_remaining, onboarding_free_scans_used, onboarding_free_scans_granted
  INTO _rem, _used, _limit;

  IF _rem IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'remaining', 0, 'used', COALESCE(_used, 0), 'limit', _limit);
  END IF;

  INSERT INTO public.onboarding_scan_events (user_id, step) VALUES (_user_id, _used);
  INSERT INTO public.credit_transactions (user_id, type, amount, description)
  VALUES (_user_id, 'free_scan', 0, 'Free onboarding scan ' || _used::text || ' of ' || _limit::text);

  RETURN jsonb_build_object('ok', true, 'remaining', _rem, 'used', _used, 'limit', _limit);
END;
$function$;

REVOKE ALL ON FUNCTION public.consume_onboarding_free_scan(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_onboarding_free_scan(uuid) TO service_role;

-- Retire direct client-callable free scan consumption / legacy ad-scan increment so scan #4 cannot bypass paywall.
REVOKE ALL ON FUNCTION public.consume_free_scan() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_free_scan() TO service_role;

REVOKE ALL ON FUNCTION public.consume_onboarding_ad_scan(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_onboarding_ad_scan(text) TO service_role;

-- Safe failure restoration bounded strictly by recorded onboarding_free_scans_granted.
CREATE OR REPLACE FUNCTION public.restore_free_scan(_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _limit integer;
  _rem integer;
  _used integer;
BEGIN
  IF _user_id IS NULL THEN RAISE EXCEPTION 'missing_user'; END IF;
  SELECT free_scans_remaining, onboarding_free_scans_used, onboarding_free_scans_granted
  INTO _rem, _used, _limit
  FROM public.profiles
  WHERE id = _user_id
  FOR UPDATE;

  IF _rem IS NULL THEN RETURN; END IF;
  _limit := COALESCE(_limit, 0);
  IF _limit <= 0 THEN RETURN; END IF;

  IF COALESCE(_used, 0) > 0 AND COALESCE(_rem, 0) < _limit THEN
    UPDATE public.profiles
    SET free_scans_remaining = LEAST(free_scans_remaining + 1, _limit),
        onboarding_free_scans_used = GREATEST(onboarding_free_scans_used - 1, 0)
    WHERE id = _user_id;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.restore_free_scan(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.restore_free_scan(uuid) TO service_role;

-- Prevent daily free refill from unlocking a 4th free scan after the 3-scan onboarding allowance.
CREATE OR REPLACE FUNCTION public.claim_daily_free_scan()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _rem integer := 0;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  SELECT COALESCE(free_scans_remaining, 0) INTO _rem FROM public.profiles WHERE id = _uid;
  RETURN jsonb_build_object('granted', false, 'reason', 'onboarding_only', 'remaining', _rem);
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_daily_free_scan() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_daily_free_scan() TO authenticated;

-- Admin-only helper: checks admin role or service_role internally; PUBLIC/anon explicitly revoked.
CREATE OR REPLACE FUNCTION public.admin_reset_free_scans(_user_id uuid, _count integer DEFAULT 3)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _rem integer;
BEGIN
  IF NOT (
    public.has_role(auth.uid(), 'admin')
    OR COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
  ) THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;
  IF _count IS NULL OR _count < 0 OR _count > 100 THEN RAISE EXCEPTION 'invalid_count'; END IF;
  UPDATE public.profiles
    SET free_scans_remaining = _count,
        free_scans_expires_at = NULL,
        onboarding_free_scans_granted = _count,
        onboarding_free_scans_used = 0,
        onboarding_ad_scans_used = 0,
        onboarding_ad_scans_allowed = greatest(onboarding_ad_scans_allowed, _count)
    WHERE id = _user_id RETURNING free_scans_remaining INTO _rem;
  IF _rem IS NULL THEN RAISE EXCEPTION 'user_not_found'; END IF;
  RETURN _rem;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_reset_free_scans(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_reset_free_scans(uuid, integer) TO authenticated, service_role;
