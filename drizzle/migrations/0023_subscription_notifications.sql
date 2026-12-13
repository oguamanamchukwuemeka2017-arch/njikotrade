-- Phase 9B: Subscription Expiration & Renewal Notifications
-- Strictly isolated from `public.scan_alerts` and `public.community_outcome_reminders`.
-- Guarantees entitlement-scoped identity, deduplicated in-app + multi-device push delivery,
-- Phase 9A expiry-cleanup compatibility, safe renewal cancellation, and zero historical backlog.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS subscription_notifications boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS subscription_entitlement_id uuid;

-- Inherit existing global reminder opt-out so users who previously turned off notifications stay opted out.
UPDATE public.profiles
SET subscription_notifications = false
WHERE auto_scan_reminders IS FALSE
  AND subscription_notifications IS TRUE;

-- Prevent client roles from forging or tampering with subscription_entitlement_id,
-- while keeping subscription_notifications user-updatable via RLS in Settings.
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
    NEW.subscription_entitlement_id := OLD.subscription_entitlement_id;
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

CREATE TABLE IF NOT EXISTS public.subscription_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  entitlement_id uuid NOT NULL,
  milestone text NOT NULL
    CHECK (milestone IN ('activated', 'before_7d', 'before_3d', 'before_24h', 'expired')),
  plan_name text NOT NULL,
  daily_credits integer NOT NULL DEFAULT 0 CHECK (daily_credits >= 0),
  expires_at timestamptz NOT NULL,
  source_reference text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'sent', 'cancelled', 'failed')),
  remind_at timestamptz NOT NULL,
  processing_at timestamptz,
  notified_at timestamptz,
  push_sent_at timestamptz,
  dismissed boolean NOT NULL DEFAULT false,
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  next_retry_at timestamptz,
  last_error text,
  cancelled_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_sub_notif_entitlement_milestone UNIQUE (entitlement_id, milestone)
);

-- Payment retries sharing the same reference can never emit a second activation row.
CREATE UNIQUE INDEX IF NOT EXISTS uq_sub_notif_source_ref_activated
  ON public.subscription_notifications (user_id, source_reference)
  WHERE milestone = 'activated' AND source_reference IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_subscription_notifications_due
  ON public.subscription_notifications (remind_at, next_retry_at)
  WHERE dismissed = false
    AND notified_at IS NULL
    AND status IN ('pending', 'processing', 'failed');

CREATE INDEX IF NOT EXISTS idx_subscription_notifications_user_entitlement
  ON public.subscription_notifications (user_id, entitlement_id, created_at DESC);

ALTER TABLE public.subscription_notifications ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'subscription_notifications'
      AND policyname = 'Users read own subscription notifications'
  ) THEN
    CREATE POLICY "Users read own subscription notifications"
      ON public.subscription_notifications
      FOR SELECT
      TO authenticated
      USING (auth.uid() = user_id);
  END IF;
END $$;

REVOKE ALL ON TABLE public.subscription_notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.subscription_notifications TO authenticated;
GRANT ALL ON TABLE public.subscription_notifications TO service_role;

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS subscription_notification_id uuid
  REFERENCES public.subscription_notifications(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_subscription_notification_id
  ON public.notifications (subscription_notification_id)
  WHERE subscription_notification_id IS NOT NULL;

-- Enqueue milestone reminders for one subscription entitlement.
-- `_include_activation = true` is used for genuine payment activations/renewals.
-- `_include_activation = false` is used for active-only Phase 9B backfill (sends only the
-- most relevant already-entered reminder window, plus remaining future windows, and zero
-- historical activation or expired notices).
CREATE OR REPLACE FUNCTION public.schedule_subscription_notifications(
  _user_id uuid,
  _entitlement_id uuid,
  _plan text,
  _daily integer,
  _expires timestamptz,
  _source_ref text DEFAULT NULL,
  _include_activation boolean DEFAULT true,
  _cancel_outstanding boolean DEFAULT true
)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _now timestamptz := now();
  _at_7d timestamptz;
  _at_3d timestamptz;
  _at_24h timestamptz;
  _closest_missed_milestone text := NULL;
BEGIN
  IF _user_id IS NULL OR _entitlement_id IS NULL OR _plan IS NULL OR _expires IS NULL THEN
    RETURN;
  END IF;

  -- Do not schedule historical notifications for entitlements already expired.
  IF _expires <= _now THEN
    RETURN;
  END IF;

  IF _cancel_outstanding THEN
    UPDATE public.subscription_notifications
    SET status = 'cancelled',
        dismissed = true,
        cancelled_reason = 'superseded_by_renewal',
        updated_at = _now
    WHERE user_id = _user_id
      AND entitlement_id <> _entitlement_id
      AND dismissed = false
      AND notified_at IS NULL
      AND status IN ('pending', 'processing', 'failed');
  END IF;

  IF _include_activation THEN
    INSERT INTO public.subscription_notifications (
      user_id, entitlement_id, milestone, plan_name, daily_credits, expires_at, source_reference, remind_at
    )
    VALUES (
      _user_id, _entitlement_id, 'activated', _plan, GREATEST(COALESCE(_daily, 0), 0), _expires, _source_ref, _now
    )
    ON CONFLICT DO NOTHING;
  END IF;

  _at_24h := _expires - interval '24 hours';
  _at_3d := CASE WHEN _plan = 'Monthly Pro' THEN _expires - interval '3 days' ELSE NULL END;
  _at_7d := CASE WHEN _plan = 'Yearly Pro' THEN _expires - interval '7 days' ELSE NULL END;

  -- Schedule future advance windows strictly ahead of now().
  IF _at_7d IS NOT NULL AND _at_7d > _now THEN
    INSERT INTO public.subscription_notifications (
      user_id, entitlement_id, milestone, plan_name, daily_credits, expires_at, source_reference, remind_at
    )
    VALUES (
      _user_id, _entitlement_id, 'before_7d', _plan, GREATEST(COALESCE(_daily, 0), 0), _expires, _source_ref, _at_7d
    )
    ON CONFLICT DO NOTHING;
  END IF;

  IF _at_3d IS NOT NULL AND _at_3d > _now THEN
    INSERT INTO public.subscription_notifications (
      user_id, entitlement_id, milestone, plan_name, daily_credits, expires_at, source_reference, remind_at
    )
    VALUES (
      _user_id, _entitlement_id, 'before_3d', _plan, GREATEST(COALESCE(_daily, 0), 0), _expires, _source_ref, _at_3d
    )
    ON CONFLICT DO NOTHING;
  END IF;

  IF _at_24h > _now THEN
    INSERT INTO public.subscription_notifications (
      user_id, entitlement_id, milestone, plan_name, daily_credits, expires_at, source_reference, remind_at
    )
    VALUES (
      _user_id, _entitlement_id, 'before_24h', _plan, GREATEST(COALESCE(_daily, 0), 0), _expires, _source_ref, _at_24h
    )
    ON CONFLICT DO NOTHING;
  END IF;

  -- During active-only backfill, if an active entitlement is already inside a reminder window,
  -- enqueue only the single closest/most relevant outstanding advance reminder (never all missed windows).
  IF NOT _include_activation THEN
    IF _at_24h <= _now THEN
      _closest_missed_milestone := 'before_24h';
    ELSIF _at_3d IS NOT NULL AND _at_3d <= _now THEN
      _closest_missed_milestone := 'before_3d';
    ELSIF _at_7d IS NOT NULL AND _at_7d <= _now THEN
      _closest_missed_milestone := 'before_7d';
    END IF;

    IF _closest_missed_milestone IS NOT NULL THEN
      INSERT INTO public.subscription_notifications (
        user_id, entitlement_id, milestone, plan_name, daily_credits, expires_at, source_reference, remind_at
      )
      VALUES (
        _user_id, _entitlement_id, _closest_missed_milestone, _plan, GREATEST(COALESCE(_daily, 0), 0), _expires, _source_ref, _now
      )
      ON CONFLICT DO NOTHING;
    END IF;
  END IF;

  -- Schedule expiration notice at exact expiry timestamp (retaining original plan_name & daily_credits
  -- even if Phase 9A expiry cleanup clears subscription_plan on profiles first).
  INSERT INTO public.subscription_notifications (
    user_id, entitlement_id, milestone, plan_name, daily_credits, expires_at, source_reference, remind_at
  )
  VALUES (
    _user_id, _entitlement_id, 'expired', _plan, GREATEST(COALESCE(_daily, 0), 0), _expires, _source_ref, _expires
  )
  ON CONFLICT DO NOTHING;
END $function$;

REVOKE ALL ON FUNCTION public.schedule_subscription_notifications(uuid, uuid, text, integer, timestamptz, text, boolean, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.schedule_subscription_notifications(uuid, uuid, text, integer, timestamptz, text, boolean, boolean) TO service_role;

-- Update activate_subscription (service_role only, unchanged signature) to mint a unique
-- entitlement_id and atomically schedule activation confirmation + expiry cadence.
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
  _entitlement_id uuid := gen_random_uuid();
  _new_expires timestamptz;
BEGIN
  IF _user_id IS NULL OR _ref IS NULL OR length(trim(_ref)) = 0 THEN
    RAISE EXCEPTION 'invalid_subscription_activation';
  END IF;
  IF _plan IS NULL OR _plan NOT IN ('Weekly Pro', 'Monthly Pro', 'Yearly Pro') OR COALESCE(_daily, 0) <= 0 OR COALESCE(_days, 0) <= 0 THEN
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
    subscription_entitlement_id = _entitlement_id,
    subscription_expires_at = GREATEST(COALESCE(subscription_expires_at, now()), now()) + make_interval(days => _days)
  WHERE id = _user_id
  RETURNING subscription_expires_at INTO _new_expires;

  IF NOT FOUND OR _new_expires IS NULL THEN
    RAISE EXCEPTION 'user_not_found';
  END IF;

  PERFORM public.schedule_subscription_notifications(
    _user_id,
    _entitlement_id,
    _plan,
    _daily,
    _new_expires,
    _ref,
    true,
    true
  );
END $function$;

REVOKE ALL ON FUNCTION public.activate_subscription(uuid, text, integer, integer, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.activate_subscription(uuid, text, integer, integer, text, integer) TO service_role;

-- Backfill ONLY currently active subscriptions (`subscription_expires_at > now()`),
-- preserving grandfathered daily allowances and scheduling zero historical expired
-- or historical activation notifications.
DO $$
DECLARE
  _r record;
  _ent_id uuid;
BEGIN
  FOR _r IN
    SELECT id, subscription_plan, subscription_daily_credits, subscription_expires_at, subscription_entitlement_id
    FROM public.profiles
    WHERE subscription_expires_at IS NOT NULL
      AND subscription_expires_at > now()
      AND subscription_plan IN ('Weekly Pro', 'Monthly Pro', 'Yearly Pro')
      AND COALESCE(subscription_daily_credits, 0) > 0
    FOR UPDATE SKIP LOCKED
  LOOP
    IF _r.subscription_entitlement_id IS NULL THEN
      _ent_id := gen_random_uuid();
      UPDATE public.profiles
      SET subscription_entitlement_id = _ent_id
      WHERE id = _r.id
        AND subscription_entitlement_id IS NULL;
    ELSE
      _ent_id := _r.subscription_entitlement_id;
    END IF;
    PERFORM public.schedule_subscription_notifications(
      _r.id,
      _ent_id,
      _r.subscription_plan,
      _r.subscription_daily_credits,
      _r.subscription_expires_at,
      NULL,
      false,
      false
    );
  END LOOP;
END $$;
