-- Phase 9A: Automatic Daily Subscription Credit Replenishment & Maintenance Support
-- Reuses existing UTC 00:00 (01:00 WAT / Africa/Lagos) subscription columns and
-- sync_subscription_refill / reset_subscription_credits infrastructure with:
-- 1) Partial index on public.profiles so background sweeps avoid full-table scans.
-- 2) Accurate `subscription_refill` credit_transactions audit rows ONLY when credits > 0 are added.
-- 3) Bounded, non-overlapping, lock-safe batch RPC (`run_daily_subscription_refills`) using SKIP LOCKED.
-- 4) Existing `reset_subscription_credits()` preserved as a thin wrapper.
-- NOTE: Does NOT activate pg_cron or Cloudflare schedules in this migration.

CREATE INDEX IF NOT EXISTS profiles_subscription_expires_refill_idx
  ON public.profiles (subscription_expires_at, subscription_next_refill_at, subscription_last_refill_on)
  WHERE subscription_expires_at IS NOT NULL
     OR subscription_plan IS NOT NULL
     OR COALESCE(subscription_credits, 0) > 0;

-- Authoritative single-user refill & expiry sync (service_role only).
-- Daily refill cadence: 00:00 UTC (= 01:00 WAT / Africa/Lagos).
-- Restores active plan balances up to `subscription_daily_credits` without stacking
-- across missed days, writes an idempotent `subscription_refill` ledger entry only
-- when credits > 0 were replenished, and clears expired subscription_* columns
-- while leaving permanent wallet, purchased, and referral credits untouched.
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
  _prev_cr integer;
  _added integer;
  _expires timestamptz;
  _next_refill timestamptz;
  _last_on date;
  _ref_key text;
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

  -- Exact expiry enforcement: clear expired subscription columns without touching
  -- permanent wallet (`credits`), `purchased_credits`, or `referral_credits`.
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

  IF _expires IS NULL OR _plan IS NULL OR _plan NOT IN ('Weekly Pro', 'Monthly Pro', 'Yearly Pro') OR COALESCE(_daily, 0) <= 0 THEN
    RETURN jsonb_build_object('refilled', false, 'reason', 'no_active_plan', 'subscription_credits', COALESCE(_sub_cr, 0));
  END IF;

  -- Prevent duplicate grants within the same UTC day even if subscription_next_refill_at
  -- is stale/inconsistent, or when the next refill timestamp is still in the future.
  IF (_last_on IS NOT NULL AND _last_on >= _utc_today)
     OR (_next_refill IS NOT NULL AND _next_refill > now()) THEN
    RETURN jsonb_build_object('refilled', false, 'reason', 'not_due', 'subscription_credits', COALESCE(_sub_cr, 0));
  END IF;

  _prev_cr := GREATEST(COALESCE(_sub_cr, 0), 0);
  _added := GREATEST(_daily - _prev_cr, 0);

  -- Non-retroactive replacement: restores strictly up to 1x today's daily allowance.
  UPDATE public.profiles SET
    subscription_credits = _daily,
    subscription_last_refill_on = _utc_today,
    subscription_next_refill_at = _next_midnight
  WHERE id = _user_id;

  -- Always record a credit_transactions audit row when genuine balance replenishment occurs (_added > 0).
  IF _added > 0 THEN
    _ref_key := 'subrefill_' || _user_id::text || '_' || to_char(_utc_today, 'YYYY-MM-DD');
    INSERT INTO public.credit_transactions (user_id, type, amount, description, reference, credit_source_type)
    VALUES (
      _user_id,
      'subscription_refill',
      _added,
      _plan || ' daily refill (+' || _added::text || ' CR to ' || _daily::text || ' CR)',
      _ref_key,
      'subscription'
    );
  END IF;

  RETURN jsonb_build_object(
    'refilled', true,
    'credits_added', _added,
    'previous_credits', _prev_cr,
    'subscription_credits', _daily,
    'daily_allowance', _daily,
    'plan', _plan,
    'next_refill_at', _next_midnight
  );
END $function$;

REVOKE ALL ON FUNCTION public.sync_subscription_refill(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_subscription_refill(uuid) TO service_role;

-- Bounded, overlap-safe background replenishment & expiry cleanup.
-- Uses `profiles_subscription_expires_refill_idx` and `FOR UPDATE SKIP LOCKED`
-- so concurrent scans, refunds, renewals, and background ticks remain transaction-safe.
CREATE OR REPLACE FUNCTION public.run_daily_subscription_refills(_limit integer DEFAULT 200)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _utc_today date := (now() AT TIME ZONE 'UTC')::date;
  _cap integer := LEAST(GREATEST(COALESCE(_limit, 200), 1), 500);
  _scanned integer := 0;
  _refilled integer := 0;
  _already_full integer := 0;
  _expired_cleared integer := 0;
  _credits_added integer := 0;
  _rec record;
  _res jsonb;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('run_daily_subscription_refills')) THEN
    RETURN jsonb_build_object(
      'skipped_busy', true,
      'scanned', 0,
      'refilled', 0,
      'already_full', 0,
      'expired_cleared', 0,
      'credits_added', 0
    );
  END IF;

  FOR _rec IN
    SELECT p.id
    FROM public.profiles p
    WHERE (
      p.subscription_expires_at IS NOT NULL
      AND p.subscription_expires_at <= now()
      AND (
        p.subscription_plan IS NOT NULL
        OR COALESCE(p.subscription_credits, 0) > 0
        OR COALESCE(p.subscription_daily_credits, 0) > 0
        OR p.subscription_next_refill_at IS NOT NULL
      )
    )
    OR (
      p.subscription_expires_at > now()
      AND p.subscription_plan IN ('Weekly Pro', 'Monthly Pro', 'Yearly Pro')
      AND COALESCE(p.subscription_daily_credits, 0) > 0
      AND (p.subscription_last_refill_on IS NULL OR p.subscription_last_refill_on < _utc_today)
      AND (p.subscription_next_refill_at IS NULL OR p.subscription_next_refill_at <= now())
    )
    ORDER BY p.subscription_expires_at ASC NULLS LAST
    LIMIT _cap
    FOR UPDATE OF p SKIP LOCKED
  LOOP
    _scanned := _scanned + 1;
    _res := public.sync_subscription_refill(_rec.id);
    IF COALESCE(_res->>'reason', '') = 'expired' THEN
      _expired_cleared := _expired_cleared + 1;
    ELSIF COALESCE((_res->>'refilled')::boolean, false) THEN
      IF COALESCE((_res->>'credits_added')::integer, 0) > 0 THEN
        _refilled := _refilled + 1;
        _credits_added := _credits_added + COALESCE((_res->>'credits_added')::integer, 0);
      ELSE
        _already_full := _already_full + 1;
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'skipped_busy', false,
    'scanned', _scanned,
    'refilled', _refilled,
    'already_full', _already_full,
    'expired_cleared', _expired_cleared,
    'credits_added', _credits_added
  );
END $function$;

REVOKE ALL ON FUNCTION public.run_daily_subscription_refills(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_daily_subscription_refills(integer) TO service_role;

-- Preserve compatibility for any existing callers of reset_subscription_credits().
CREATE OR REPLACE FUNCTION public.reset_subscription_credits()
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM public.run_daily_subscription_refills(500);
END $function$;

REVOKE ALL ON FUNCTION public.reset_subscription_credits() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_subscription_credits() TO service_role;
