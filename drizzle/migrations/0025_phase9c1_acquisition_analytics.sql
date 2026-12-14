-- Phase 9C-1: Advertising Readiness, Privacy-Conscious Attribution, and Authoritative Funnel Analytics
-- Local candidate migration (DO NOT APPLY WITHOUT EXPLICIT APPROVAL).

-- 1. First-touch campaign attribution table (privacy-scoped: no PII, emails, tokens, balances, or trades)
CREATE TABLE IF NOT EXISTS public.user_acquisition_attribution (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  landing_path text,
  account_created_at timestamptz,
  is_new_registration boolean NOT NULL DEFAULT false,
  attributed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_acquisition_attribution_non_empty CHECK (
    utm_source IS NOT NULL OR utm_medium IS NOT NULL OR utm_campaign IS NOT NULL
  )
);

CREATE INDEX IF NOT EXISTS user_acquisition_attribution_campaign_idx
  ON public.user_acquisition_attribution (utm_source, utm_medium, utm_campaign, attributed_at DESC);

ALTER TABLE public.user_acquisition_attribution ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own acquisition attribution" ON public.user_acquisition_attribution;
CREATE POLICY "Users read own acquisition attribution"
  ON public.user_acquisition_attribution
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Admins read acquisition attribution" ON public.user_acquisition_attribution;
CREATE POLICY "Admins read acquisition attribution"
  ON public.user_acquisition_attribution
  FOR SELECT
  TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

REVOKE ALL ON TABLE public.user_acquisition_attribution FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.user_acquisition_attribution TO authenticated;
GRANT ALL ON TABLE public.user_acquisition_attribution TO service_role;

-- 2. Performance indexes for period-filtered analytics queries (no historical data altered)
CREATE INDEX IF NOT EXISTS app_events_event_created_idx
  ON public.app_events (event, created_at DESC, user_id);

CREATE INDEX IF NOT EXISTS credit_transactions_paid_created_idx
  ON public.credit_transactions (type, created_at DESC, user_id)
  WHERE type IN ('subscription', 'topup', 'usd_deposit');

CREATE INDEX IF NOT EXISTS trades_ai_user_created_idx
  ON public.trades (user_id, created_at ASC)
  WHERE source IS DISTINCT FROM 'manual';

-- 3. Authenticated idempotent first-touch attribution recorder
CREATE OR REPLACE FUNCTION public.record_acquisition_attribution(
  _utm_source text DEFAULT NULL,
  _utm_medium text DEFAULT NULL,
  _utm_campaign text DEFAULT NULL,
  _landing_path text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _source text := NULLIF(left(btrim(COALESCE(_utm_source, '')), 120), '');
  _medium text := NULLIF(left(btrim(COALESCE(_utm_medium, '')), 120), '');
  _campaign text := NULLIF(left(btrim(COALESCE(_utm_campaign, '')), 120), '');
  _path text := NULLIF(left(split_part(split_part(btrim(COALESCE(_landing_path, '')), '?', 1), '#', 1), 160), '');
  _path_normalized text;
  _profile_created_at timestamptz;
  _is_new_reg boolean := false;
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'unauthorized';
  END IF;

  -- Reject sensitive patterns: emails, URLs, JWTs, OAuth codes/tokens, HTML/script punctuation.
  IF _source ~* '(@|https?://|access_token=|refresh_token=|token=|code=|secret=|password=|apikey=|^eyJ|[<>"{};\\])' THEN
    _source := NULL;
  END IF;
  IF _medium ~* '(@|https?://|access_token=|refresh_token=|token=|code=|secret=|password=|apikey=|^eyJ|[<>"{};\\])' THEN
    _medium := NULL;
  END IF;
  IF _campaign ~* '(@|https?://|access_token=|refresh_token=|token=|code=|secret=|password=|apikey=|^eyJ|[<>"{};\\])' THEN
    _campaign := NULL;
  END IF;

  IF _source IS NULL AND _medium IS NULL AND _campaign IS NULL THEN
    RETURN false;
  END IF;

  -- Restrict landing_path strictly to approved public routes; reject private/auth-callback/admin routes.
  IF _path IS NOT NULL AND NOT (_path ~* '(@|access_token|refresh_token|bearer|secret|password|apikey|^eyJ|[<>"{};\\])') THEN
    IF left(_path, 1) <> '/' THEN
      _path := '/' || _path;
    END IF;
    _path_normalized := lower(regexp_replace(_path, '/+$', ''));
    IF _path_normalized = '' THEN _path_normalized := '/'; END IF;

    IF _path_normalized IN ('/', '/auth', '/leaderboard', '/learn', '/privacy', '/terms', '/videos', '/wallet', '/scan') THEN
      _path := _path_normalized;
    ELSIF _path_normalized = '/ref' OR _path_normalized LIKE '/ref/%' THEN
      _path := '/ref';
    ELSIF _path_normalized = '/u' OR _path_normalized LIKE '/u/%' THEN
      _path := '/u';
    ELSE
      _path := NULL;
    END IF;
  ELSE
    _path := NULL;
  END IF;

  -- Approximate registration attribution window: distinguishes users attributed within 24h of
  -- profile creation from existing users clicking new campaigns (>24h after account creation).
  SELECT created_at INTO _profile_created_at
  FROM public.profiles
  WHERE id = _uid;

  _is_new_reg := (
    _profile_created_at IS NOT NULL
    AND (now() - _profile_created_at) <= interval '24 hours'
  );

  INSERT INTO public.user_acquisition_attribution (
    user_id,
    utm_source,
    utm_medium,
    utm_campaign,
    landing_path,
    account_created_at,
    is_new_registration
  )
  VALUES (
    _uid,
    lower(_source),
    lower(_medium),
    lower(_campaign),
    _path,
    _profile_created_at,
    _is_new_reg
  )
  ON CONFLICT (user_id) DO NOTHING;

  RETURN FOUND;
END;
$function$;

REVOKE ALL ON FUNCTION public.record_acquisition_attribution(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_acquisition_attribution(text, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_acquisition_attribution(text, text, text, text) TO service_role;

-- 4. Authoritative period-aware Growth & Acquisition Funnel RPC (Admin-only)
CREATE OR REPLACE FUNCTION public.admin_acquisition_funnel(_period text DEFAULT 'all')
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _clean_period text := lower(btrim(COALESCE(_period, 'all')));
  _since timestamptz;
  _result jsonb;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF _clean_period NOT IN ('today', '7d', '30d', 'all') THEN
    RAISE EXCEPTION 'invalid_period';
  END IF;

  _since := CASE _clean_period
    WHEN 'today' THEN date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
    WHEN '7d' THEN now() - interval '7 days'
    WHEN '30d' THEN now() - interval '30 days'
    ELSE NULL
  END;

  WITH user_scans AS (
    SELECT
      user_id,
      created_at,
      row_number() OVER (PARTITION BY user_id ORDER BY created_at ASC, id ASC) AS scan_seq
    FROM public.trades
    WHERE source IS DISTINCT FROM 'manual'
  ),
  first_scans AS (
    SELECT user_id, created_at AS first_scan_at
    FROM user_scans
    WHERE scan_seq = 1
  ),
  third_ai_scans AS (
    SELECT user_id, created_at AS third_ai_scan_at
    FROM user_scans
    WHERE scan_seq = 3
  ),
  -- Authoritative timestamped free-scan onboarding completion from Phase 8D-2 scan_credit_charges ledger
  -- Matched strictly to live DB check constraints (`debit_status = 'completed'`, verified non-restored).
  committed_free_charges AS (
    SELECT
      scc.user_id,
      COALESCE(t.created_at, scc.completed_at, scc.created_at) AS scan_at,
      row_number() OVER (
        PARTITION BY scc.user_id
        ORDER BY COALESCE(t.created_at, scc.completed_at, scc.created_at) ASC, scc.id ASC
      ) AS free_seq
    FROM public.scan_credit_charges scc
    JOIN public.trades t ON t.id = scc.trade_id AND t.source IS DISTINCT FROM 'manual'
    WHERE scc.free_scan_consumed = true
      AND COALESCE(scc.free_scan_restored, false) = false
      AND scc.debit_status = 'completed'
      AND COALESCE(scc.refund_status, 'none') NOT IN ('free_scan_restored', 'refunded')
  ),
  current_free_onboarding AS (
    SELECT
      p.id AS user_id,
      true AS completed_current_three,
      cfc.scan_at AS timestamped_third_free_at
    FROM public.profiles p
    LEFT JOIN committed_free_charges cfc
      ON cfc.user_id = p.id
      AND cfc.free_seq = GREATEST(p.onboarding_free_scans_granted, 3)
    WHERE p.onboarding_free_scans_granted > 0
      AND p.onboarding_free_scans_used >= p.onboarding_free_scans_granted
  ),
  legacy_ad_onboarding AS (
    SELECT p.id AS user_id
    FROM public.profiles p
    WHERE p.onboarding_ad_scans_allowed > 0
      AND p.onboarding_ad_scans_used >= p.onboarding_ad_scans_allowed
  ),
  raw_checkouts AS (
    SELECT user_id, created_at
    FROM public.app_events
    WHERE event = 'checkout_initiated'
      AND (_since IS NULL OR created_at >= _since)
    UNION ALL
    SELECT pi.user_id, pi.created_at
    FROM public.payment_intents pi
    WHERE pi.kind IN ('subscription', 'topup')
      AND (_since IS NULL OR pi.created_at >= _since)
      AND NOT EXISTS (
        SELECT 1
        FROM public.app_events ae
        WHERE ae.user_id = pi.user_id
          AND ae.event = 'checkout_initiated'
          AND ae.created_at BETWEEN pi.created_at - interval '2 minutes' AND pi.created_at + interval '2 minutes'
      )
  ),
  -- Authoritative qualifying paid conversions: exclude wallet deposits (usd_deposit), admin adjustments,
  -- daily refills (subscription_refill), free/referral/creator rewards, and zero-ref/admin/comp grants.
  tx_payments AS (
    SELECT
      user_id,
      type AS kind,
      COALESCE(NULLIF(btrim(reference), ''), id::text) AS dedup_key,
      min(created_at) AS paid_at
    FROM public.credit_transactions
    WHERE COALESCE(NULLIF(btrim(reference), ''), '') <> ''
      AND (type = 'subscription' OR (type = 'topup' AND amount > 0))
      AND reference !~* '^(admin|refill|free|test|manual|comp)'
      AND COALESCE(description, '') !~* '(admin|complimentary|manual grant)'
    GROUP BY user_id, type, COALESCE(NULLIF(btrim(reference), ''), id::text)
  ),
  intent_confirmed_payments AS (
    SELECT
      pi.user_id,
      pi.kind,
      pi.reference AS dedup_key,
      min(COALESCE(pi.confirmed_at, pi.updated_at, pi.created_at)) AS paid_at
    FROM public.payment_intents pi
    WHERE pi.status = 'confirmed'
      AND pi.kind IN ('subscription', 'topup')
      AND COALESCE(NULLIF(btrim(pi.reference), ''), '') <> ''
      AND pi.reference !~* '^(admin|refill|free|test|manual|comp)'
    GROUP BY pi.user_id, pi.kind, pi.reference
  ),
  -- Cross-table canonical deduplication anchored deterministically on ledger credit time when both exist
  unified_payments AS (
    SELECT
      COALESCE(tx.user_id, pi.user_id) AS user_id,
      COALESCE(tx.kind, pi.kind) AS kind,
      COALESCE(tx.dedup_key, pi.dedup_key) AS dedup_key,
      COALESCE(tx.paid_at, pi.paid_at) AS paid_at
    FROM tx_payments tx
    FULL OUTER JOIN intent_confirmed_payments pi
      ON tx.user_id = pi.user_id
      AND tx.dedup_key = pi.dedup_key
  ),
  ranked_payments AS (
    SELECT
      *,
      row_number() OVER (PARTITION BY user_id ORDER BY paid_at ASC, dedup_key ASC) AS purchase_seq,
      row_number() OVER (PARTITION BY user_id, kind ORDER BY paid_at ASC, dedup_key ASC) AS kind_seq
    FROM unified_payments
  ),
  user_payment_summary AS (
    SELECT
      user_id,
      min(paid_at) AS first_paid_at,
      count(*) AS lifetime_orders,
      count(*) FILTER (WHERE _since IS NULL OR paid_at >= _since) AS period_orders,
      count(*) FILTER (WHERE kind = 'subscription' AND (_since IS NULL OR paid_at >= _since)) AS period_subscriptions,
      count(*) FILTER (WHERE kind = 'subscription' AND kind_seq = 1 AND (_since IS NULL OR paid_at >= _since)) AS period_initial_subscriptions,
      count(*) FILTER (WHERE kind = 'subscription' AND kind_seq >= 2 AND (_since IS NULL OR paid_at >= _since)) AS period_repeat_subscriptions,
      count(*) FILTER (WHERE kind = 'topup' AND (_since IS NULL OR paid_at >= _since)) AS period_topups
    FROM ranked_payments
    GROUP BY user_id
  ),
  wallet_deposits AS (
    SELECT
      COALESCE(tx.user_id, pi.user_id) AS user_id,
      COALESCE(tx.dedup_key, pi.dedup_key) AS dedup_key,
      COALESCE(tx.paid_at, pi.paid_at) AS paid_at
    FROM (
      SELECT user_id, COALESCE(NULLIF(btrim(reference), ''), id::text) AS dedup_key, min(created_at) AS paid_at
      FROM public.credit_transactions
      WHERE type = 'usd_deposit'
        AND COALESCE(NULLIF(btrim(reference), ''), '') <> ''
      GROUP BY user_id, COALESCE(NULLIF(btrim(reference), ''), id::text)
    ) tx
    FULL OUTER JOIN (
      SELECT user_id, reference AS dedup_key, min(COALESCE(confirmed_at, updated_at, created_at)) AS paid_at
      FROM public.payment_intents
      WHERE status = 'confirmed'
        AND kind = 'usd_deposit'
        AND COALESCE(NULLIF(btrim(reference), ''), '') <> ''
      GROUP BY user_id, reference
    ) pi ON tx.user_id = pi.user_id AND tx.dedup_key = pi.dedup_key
  ),
  period_wallet_deposits AS (
    SELECT *
    FROM wallet_deposits
    WHERE _since IS NULL OR paid_at >= _since
  ),
  -- Per-user 1:1 attribution + cohort + period-activity join so multiple payments never inflate user counts
  campaign_user_facts AS (
    SELECT
      p.id AS user_id,
      COALESCE(ua.utm_source, '(unattributed)') AS utm_source,
      COALESCE(ua.utm_medium, '—') AS utm_medium,
      COALESCE(ua.utm_campaign, '—') AS utm_campaign,
      (
        (_since IS NULL OR p.created_at >= _since)
        AND COALESCE(ua.is_new_registration, true)
      ) AS is_cohort_new_registration,
      (
        ua.user_id IS NOT NULL
        AND NOT ua.is_new_registration
        AND (_since IS NULL OR ua.attributed_at >= _since)
      ) AS is_existing_user_reengagement,
      (fs.user_id IS NOT NULL AND (_since IS NULL OR fs.first_scan_at >= _since)) AS has_period_first_scan,
      (fs.user_id IS NOT NULL) AS has_lifetime_first_scan,
      (cfo.user_id IS NOT NULL) AS has_current_three_free_all_time,
      (ups.period_orders > 0) AS is_period_paying_customer,
      (ups.first_paid_at IS NOT NULL) AS is_lifetime_paying_customer,
      COALESCE(ups.period_orders, 0) AS period_orders
    FROM public.profiles p
    LEFT JOIN public.user_acquisition_attribution ua ON ua.user_id = p.id
    LEFT JOIN first_scans fs ON fs.user_id = p.id
    LEFT JOIN current_free_onboarding cfo ON cfo.user_id = p.id
    LEFT JOIN user_payment_summary ups ON ups.user_id = p.id
  ),
  campaign_rows AS (
    SELECT
      utm_source,
      utm_medium,
      utm_campaign,
      count(DISTINCT user_id) FILTER (WHERE is_cohort_new_registration) AS new_registrations,
      count(DISTINCT user_id) FILTER (WHERE is_existing_user_reengagement) AS existing_user_touches,
      count(DISTINCT user_id) FILTER (WHERE is_cohort_new_registration AND has_lifetime_first_scan) AS cohort_first_scans,
      count(DISTINCT user_id) FILTER (WHERE is_cohort_new_registration AND has_current_three_free_all_time) AS cohort_three_free_scans,
      count(DISTINCT user_id) FILTER (WHERE is_cohort_new_registration AND is_lifetime_paying_customer) AS cohort_paying_customers,
      count(DISTINCT user_id) FILTER (WHERE has_period_first_scan) AS period_first_scans,
      count(DISTINCT user_id) FILTER (WHERE is_period_paying_customer) AS period_paying_customers,
      sum(period_orders)::bigint AS qualifying_payments
    FROM campaign_user_facts
    WHERE is_cohort_new_registration
       OR is_existing_user_reengagement
       OR has_period_first_scan
       OR is_period_paying_customer
    GROUP BY utm_source, utm_medium, utm_campaign
    ORDER BY (utm_source = '(unattributed)') ASC, period_paying_customers DESC, new_registrations DESC
    LIMIT 25
  )
  SELECT jsonb_build_object(
    'period', _clean_period,
    'since', _since,
    'total_registered_users', (SELECT count(*) FROM public.profiles),
    'new_registrations', (
      SELECT count(*)
      FROM public.profiles
      WHERE _since IS NULL OR created_at >= _since
    ),
    'onboarding_free_scans_granted_users', (
      SELECT count(*)
      FROM public.profiles
      WHERE onboarding_free_scans_granted > 0
        AND (_since IS NULL OR created_at >= _since)
    ),
    'legacy_ad_scans_granted_users', (
      SELECT count(*)
      FROM public.profiles
      WHERE onboarding_ad_scans_allowed > 0
        AND (_since IS NULL OR created_at >= _since)
    ),
    'first_scan_completed', (
      SELECT count(*)
      FROM first_scans
      WHERE _since IS NULL OR first_scan_at >= _since
    ),
    -- Strictly separated 3 onboarding/usage cohorts (never conflated, never borrowing third AI trade timestamp)
    'current_three_free_completed', (SELECT count(*) FROM current_free_onboarding),
    'current_three_free_completed_timestamped_in_period', (
      SELECT count(*)
      FROM current_free_onboarding
      WHERE timestamped_third_free_at IS NOT NULL
        AND (_since IS NULL OR timestamped_third_free_at >= _since)
    ),
    'legacy_ad_three_completed', (SELECT count(*) FROM legacy_ad_onboarding),
    'users_three_plus_ai_scans', (
      SELECT count(*)
      FROM third_ai_scans
      WHERE _since IS NULL OR third_ai_scan_at >= _since
    ),
    'pricing_visitors', (
      SELECT count(DISTINCT user_id)
      FROM public.app_events
      WHERE event IN ('view_pricing', 'pricing_view')
        AND (_since IS NULL OR created_at >= _since)
    ),
    'checkout_initiations', (SELECT count(*) FROM raw_checkouts),
    'checkout_users', (SELECT count(DISTINCT user_id) FROM raw_checkouts),
    -- Mutually exclusive paying customer breakdowns:
    -- * For bounded periods (today/7d/30d): first_time (first_paid_at >= _since) + returning (first_paid_at < _since) = unique_paying_customers
    -- * For all time (_since IS NULL): first_time_only (lifetime_orders = 1) + returning (lifetime_orders >= 2) = unique_paying_customers
    'unique_paying_customers', (
      SELECT count(*)
      FROM user_payment_summary
      WHERE period_orders > 0
    ),
    'first_time_paying_customers', (
      SELECT count(*)
      FROM user_payment_summary
      WHERE period_orders > 0
        AND (
          (_since IS NOT NULL AND first_paid_at >= _since)
          OR (_since IS NULL AND lifetime_orders = 1)
        )
    ),
    'returning_paying_customers', (
      SELECT count(*)
      FROM user_payment_summary
      WHERE period_orders > 0
        AND (
          (_since IS NOT NULL AND first_paid_at < _since)
          OR (_since IS NULL AND lifetime_orders >= 2)
        )
    ),
    'ever_converted_customers', (
      SELECT count(*)
      FROM user_payment_summary
      WHERE lifetime_orders > 0
    ),
    'qualifying_payments', (
      SELECT COALESCE(sum(period_orders), 0)
      FROM user_payment_summary
    ),
    'subscription_purchases', (
      SELECT COALESCE(sum(period_subscriptions), 0)
      FROM user_payment_summary
    ),
    'initial_subscriptions', (
      SELECT COALESCE(sum(period_initial_subscriptions), 0)
      FROM user_payment_summary
    ),
    'repeat_subscription_purchases', (
      SELECT COALESCE(sum(period_repeat_subscriptions), 0)
      FROM user_payment_summary
    ),
    'confirmed_auto_renewals', NULL,
    'confirmed_auto_renewals_status', 'unavailable_historically',
    'topup_purchases', (
      SELECT COALESCE(sum(period_topups), 0)
      FROM user_payment_summary
    ),
    'wallet_deposit_users', (SELECT count(DISTINCT user_id) FROM period_wallet_deposits),
    'wallet_deposit_count', (SELECT count(*) FROM period_wallet_deposits),
    'attributed_users', (
      SELECT count(*)
      FROM public.user_acquisition_attribution
      WHERE (_since IS NULL OR attributed_at >= _since)
    ),
    'attributed_new_registrations', (
      SELECT count(*)
      FROM public.user_acquisition_attribution ua
      JOIN public.profiles p ON p.id = ua.user_id
      WHERE ua.is_new_registration = true
        AND (_since IS NULL OR p.created_at >= _since)
    ),
    'utm_breakdown', COALESCE((SELECT jsonb_agg(to_jsonb(campaign_rows)) FROM campaign_rows), '[]'::jsonb),
    'data_boundaries', jsonb_build_object(
      'pricing_events_available_since', '2026-09-25T17:10:49Z',
      'checkout_events_available_since', '2026-09-28T08:00:08Z',
      'payment_intents_available_since', '2026-12-11T11:11:12Z',
      'free_scan_charge_timestamps_available_since', '2026-12-13T07:37:00Z',
      'legacy_ad_completion_timestamps_unavailable', true,
      'current_free_scan_historical_timestamps_partial', true,
      'repeat_subscriptions_may_include_manual_repurchases', true,
      'anonymous_pre_auth_pricing_tracked', false,
      'wallet_deposits_excluded_from_revenue', true,
      'attribution_window_note', 'is_new_registration is an approximate first-touch 24h window around profile creation'
    )
  ) INTO _result;

  RETURN _result;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_acquisition_funnel(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_acquisition_funnel(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_acquisition_funnel(text) TO service_role;
