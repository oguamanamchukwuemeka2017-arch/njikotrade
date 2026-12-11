-- Phase 4: Secure, Idempotent Daily Subscription Credit Allocation
-- Guarantees:
-- 1) Active plans reset to exact subscription_daily_credits at most once per UTC day
--    (no duplicate daily grants, no stacking above daily limit, no retroactive credits for missed days).
-- 2) Permanent wallet credits (credits, purchased_credits, referral_credits) and active existing
--    subscriber allowances are preserved untouched.
-- 3) Expired subscriptions are cleared cleanly across subscription_* columns only.
-- 4) Client roles cannot mutate subscription_last_refill_on or invoke refill/activation RPCs directly.
-- NOTE: Does not activate pg_cron schedules; batch cron activation requires separate approval.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS subscription_last_refill_on date;

-- Backfill last-refill date from existing next-refill timestamps so overdue due subscribers
-- remain eligible for one non-retroactive refill while already-scheduled users wait cleanly.
UPDATE public.profiles
SET subscription_last_refill_on = ((subscription_next_refill_at - interval '1 day') AT TIME ZONE 'UTC')::date
WHERE subscription_last_refill_on IS NULL
  AND subscription_next_refill_at IS NOT NULL;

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
    NEW.subscription_last_refill_on := OLD.subscription_last_refill_on;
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

CREATE OR REPLACE FUNCTION public.activate_subscription(
  _user_id uuid,
  _plan text,
  _daily integer,
  _days integer,
  _ref text,
  _naira integer
)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _utc_today date := (now() AT TIME ZONE 'UTC')::date;
  _next_midnight timestamptz := (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC';
BEGIN
  IF _user_id IS NULL OR _ref IS NULL OR length(trim(_ref)) = 0 THEN
    RAISE EXCEPTION 'invalid_subscription_activation';
  END IF;
  IF _plan NOT IN ('Weekly Pro', 'Monthly Pro', 'Yearly Pro') OR COALESCE(_daily, 0) <= 0 OR COALESCE(_days, 0) <= 0 THEN
    RAISE EXCEPTION 'invalid_plan_parameters';
  END IF;

  INSERT INTO public.credit_transactions (user_id, type, amount, description, reference, credit_source_type)
  VALUES (_user_id, 'subscription', _daily, _plan || ' subscription ₦' || _naira::text, _ref, 'purchased');

  UPDATE public.profiles SET
    subscription_plan = _plan,
    subscription_daily_credits = _daily,
    subscription_credits = _daily,
    subscription_last_refill_on = _utc_today,
    subscription_next_refill_at = _next_midnight,
    subscription_expires_at = GREATEST(COALESCE(subscription_expires_at, now()), now()) + make_interval(days => _days)
  WHERE id = _user_id;
END $function$;

REVOKE ALL ON FUNCTION public.activate_subscription(uuid, text, integer, integer, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.activate_subscription(uuid, text, integer, integer, text, integer) TO service_role;

-- Single-user idempotent daily refill / expiry sync (safe under concurrent requests).
CREATE OR REPLACE FUNCTION public.sync_subscription_refill(_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _utc_today date := (now() AT TIME ZONE 'UTC')::date;
  _next_midnight timestamptz := (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC';
  _plan text;
  _daily integer;
  _sub_cr integer;
  _expires timestamptz;
  _next_refill timestamptz;
  _last_on date;
BEGIN
  IF _user_id IS NULL THEN
    RETURN jsonb_build_object('refilled', false, 'reason', 'missing_user');
  END IF;

  SELECT subscription_plan, subscription_daily_credits, subscription_credits,
         subscription_expires_at, subscription_next_refill_at, subscription_last_refill_on
  INTO _plan, _daily, _sub_cr, _expires, _next_refill, _last_on
  FROM public.profiles
  WHERE id = _user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('refilled', false, 'reason', 'no_profile');
  END IF;

  -- Clear expired plan without modifying permanent wallet/purchased credits.
  IF _expires IS NOT NULL AND _expires <= now() THEN
    IF _plan IS NOT NULL OR COALESCE(_sub_cr, 0) > 0 OR COALESCE(_daily, 0) > 0 OR _next_refill IS NOT NULL THEN
      UPDATE public.profiles SET
        subscription_credits = 0,
        subscription_daily_credits = 0,
        subscription_plan = NULL,
        subscription_next_refill_at = NULL
      WHERE id = _user_id;
    END IF;
    RETURN jsonb_build_object('refilled', false, 'reason', 'expired', 'subscription_credits', 0);
  END IF;

  IF _expires IS NULL OR _plan NOT IN ('Weekly Pro', 'Monthly Pro', 'Yearly Pro') OR COALESCE(_daily, 0) <= 0 THEN
    RETURN jsonb_build_object('refilled', false, 'reason', 'no_active_plan', 'subscription_credits', COALESCE(_sub_cr, 0));
  END IF;

  -- Prevent duplicate grants on the same day or when next refill timestamp is still in the future.
  IF (_next_refill IS NOT NULL AND _next_refill > now())
     OR (_next_refill IS NULL AND _last_on IS NOT NULL AND _last_on >= _utc_today) THEN
    RETURN jsonb_build_object('refilled', false, 'reason', 'not_due', 'subscription_credits', COALESCE(_sub_cr, 0));
  END IF;

  -- Non-retroactive replacement: resets strictly to today's 1x daily allowance.
  UPDATE public.profiles SET
    subscription_credits = _daily,
    subscription_last_refill_on = _utc_today,
    subscription_next_refill_at = _next_midnight
  WHERE id = _user_id;

  RETURN jsonb_build_object('refilled', true, 'subscription_credits', _daily, 'next_refill_at', _next_midnight);
END $function$;

REVOKE ALL ON FUNCTION public.sync_subscription_refill(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_subscription_refill(uuid) TO service_role;

-- Batch 00:00 UTC reset (idempotent, lock-safe, touches subscription_* columns only).
CREATE OR REPLACE FUNCTION public.reset_subscription_credits()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _utc_today date := (now() AT TIME ZONE 'UTC')::date;
  _next_midnight timestamptz := (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC';
BEGIN
  UPDATE public.profiles SET
    subscription_credits = subscription_daily_credits,
    subscription_last_refill_on = _utc_today,
    subscription_next_refill_at = _next_midnight
  WHERE subscription_expires_at > now()
    AND subscription_plan IN ('Weekly Pro', 'Monthly Pro', 'Yearly Pro')
    AND COALESCE(subscription_daily_credits, 0) > 0
    AND (
      (subscription_next_refill_at IS NOT NULL AND subscription_next_refill_at <= now())
      OR (subscription_next_refill_at IS NULL AND (subscription_last_refill_on IS NULL OR subscription_last_refill_on < _utc_today))
    );

  UPDATE public.profiles SET
    subscription_credits = 0,
    subscription_daily_credits = 0,
    subscription_plan = NULL,
    subscription_next_refill_at = NULL
  WHERE subscription_expires_at IS NOT NULL
    AND subscription_expires_at <= now()
    AND (subscription_plan IS NOT NULL OR COALESCE(subscription_credits, 0) > 0 OR COALESCE(subscription_daily_credits, 0) > 0);
END $function$;

REVOKE ALL ON FUNCTION public.reset_subscription_credits() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_subscription_credits() TO service_role;
