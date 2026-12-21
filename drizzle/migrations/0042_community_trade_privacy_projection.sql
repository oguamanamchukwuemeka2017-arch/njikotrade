-- INT-04B-1 (Stage 2A): Safe Community Feed Projection
--
-- Creates the column-restricted `public.feed_trades_public` view, supporting index,
-- and pending-setup expiration helper BEFORE switching live clients and locking down
-- direct `public.trades` policies in 0043_community_trade_rls_lockdown.sql, ensuring
-- zero feed downtime during coordinated deployment.

CREATE INDEX IF NOT EXISTS idx_trades_public_feed
  ON public.trades (created_at DESC)
  WHERE shared = true AND unpublished_at IS NULL;

CREATE OR REPLACE FUNCTION public._feed_pending_setup_expired(
  _created_at timestamptz,
  _scanned_at timestamptz,
  _trade_type text,
  _timeframe text,
  _management_next_check text,
  _entry numeric,
  _pending_order_type text,
  _pending_entry numeric,
  _pending_sl numeric,
  _pending_tp numeric
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  _anchor timestamptz := COALESCE(_scanned_at, _created_at);
  _tt text := pg_catalog.lower(COALESCE(_trade_type, ''));
  _tf text := pg_catalog.lower(pg_catalog.btrim(COALESCE(_timeframe, '')));
  _by_type numeric := CASE _tt
    WHEN 'scalp' THEN 15
    WHEN 'single' THEN 30
    WHEN 'swing' THEN 120
    WHEN 'position' THEN 480
    ELSE 0
  END;
  _by_tf numeric := CASE
    WHEN _tf ~ '^(m?1|1m|1min|m?3|3m|m?5|5m)$' THEN 15
    WHEN _tf ~ '^(m?15|15m|m?30|30m)$' THEN 30
    WHEN _tf ~ '^(h?1|1h|h?2|2h)$' THEN 120
    WHEN _tf ~ '^(h?4|4h|h?8|8h|h?12|12h|d1|1d|daily|w1|1w|mn|1mo)$' THEN 480
    ELSE 0
  END;
  _match text[];
  _hint_val numeric := 0;
  _hint_unit text := '';
  _hint_min numeric := 0;
  _window_min numeric;
BEGIN
  IF _anchor IS NULL THEN
    RETURN false;
  END IF;

  IF _entry IS NOT NULL
     OR NULLIF(pg_catalog.btrim(COALESCE(_pending_order_type, '')), '') IS NULL
     OR _pending_entry IS NULL
     OR _pending_sl IS NULL
     OR _pending_tp IS NULL THEN
    RETURN false;
  END IF;

  IF NULLIF(pg_catalog.btrim(COALESCE(_management_next_check, '')), '') IS NOT NULL THEN
    _match := pg_catalog.regexp_match(
      pg_catalog.lower(_management_next_check),
      '([0-9]+(?:\.[0-9]+)?)\s*(minutes?|mins?|m\y|hours?|hrs?|h\y|days?|d\y)'
    );
    IF _match IS NOT NULL AND pg_catalog.array_length(_match, 1) >= 2 THEN
      _hint_val := _match[1]::numeric;
      _hint_unit := _match[2];
      IF _hint_val > 0 THEN
        IF _hint_unit LIKE 'd%' THEN
          _hint_min := LEAST(_hint_val * 1440, 10080);
        ELSIF _hint_unit LIKE 'h%' THEN
          _hint_min := LEAST(_hint_val * 60, 10080);
        ELSE
          _hint_min := LEAST(_hint_val, 10080);
        END IF;
      END IF;
    END IF;
  END IF;

  _window_min := GREATEST(
    15,
    CASE WHEN _by_type = 0 AND _by_tf = 0 THEN 30 ELSE GREATEST(_by_type, _by_tf) END,
    _hint_min
  );

  RETURN pg_catalog.now() >= (_anchor + (_window_min * interval '1 minute'));
END;
$function$;

CREATE OR REPLACE VIEW public.feed_trades_public AS
SELECT
  t.id,
  t.user_id,
  t.market,
  t.pair,
  t.timeframe,
  CASE
    WHEN (
      (auth.uid() IS NOT NULL AND t.user_id = auth.uid())
      OR (
        auth.uid() IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM public.trade_unlocks u
          WHERE u.trade_id = t.id AND u.user_id = auth.uid()
        )
      )
      OR public._feed_pending_setup_expired(
        t.created_at, t.scanned_at, t.trade_type, t.timeframe,
        t.management_next_check, t.entry, t.pending_order_type,
        t.pending_entry, t.pending_sl, t.pending_tp
      )
    )
    THEN t.entry
    ELSE NULL::numeric
  END AS entry,
  CASE
    WHEN (
      (auth.uid() IS NOT NULL AND t.user_id = auth.uid())
      OR (
        auth.uid() IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM public.trade_unlocks u
          WHERE u.trade_id = t.id AND u.user_id = auth.uid()
        )
      )
      OR public._feed_pending_setup_expired(
        t.created_at, t.scanned_at, t.trade_type, t.timeframe,
        t.management_next_check, t.entry, t.pending_order_type,
        t.pending_entry, t.pending_sl, t.pending_tp
      )
    )
    THEN t.sl
    ELSE NULL::numeric
  END AS sl,
  CASE
    WHEN (
      (auth.uid() IS NOT NULL AND t.user_id = auth.uid())
      OR (
        auth.uid() IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM public.trade_unlocks u
          WHERE u.trade_id = t.id AND u.user_id = auth.uid()
        )
      )
      OR public._feed_pending_setup_expired(
        t.created_at, t.scanned_at, t.trade_type, t.timeframe,
        t.management_next_check, t.entry, t.pending_order_type,
        t.pending_entry, t.pending_sl, t.pending_tp
      )
    )
    THEN t.tp
    ELSE NULL::numeric
  END AS tp,
  CASE
    WHEN (
      (auth.uid() IS NOT NULL AND t.user_id = auth.uid())
      OR (
        auth.uid() IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM public.trade_unlocks u
          WHERE u.trade_id = t.id AND u.user_id = auth.uid()
        )
      )
      OR public._feed_pending_setup_expired(
        t.created_at, t.scanned_at, t.trade_type, t.timeframe,
        t.management_next_check, t.entry, t.pending_order_type,
        t.pending_entry, t.pending_sl, t.pending_tp
      )
    )
    THEN t.tp1
    ELSE NULL::numeric
  END AS tp1,
  CASE
    WHEN (
      (auth.uid() IS NOT NULL AND t.user_id = auth.uid())
      OR (
        auth.uid() IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM public.trade_unlocks u
          WHERE u.trade_id = t.id AND u.user_id = auth.uid()
        )
      )
      OR public._feed_pending_setup_expired(
        t.created_at, t.scanned_at, t.trade_type, t.timeframe,
        t.management_next_check, t.entry, t.pending_order_type,
        t.pending_entry, t.pending_sl, t.pending_tp
      )
    )
    THEN t.tp2
    ELSE NULL::numeric
  END AS tp2,
  CASE
    WHEN (
      (auth.uid() IS NOT NULL AND t.user_id = auth.uid())
      OR (
        auth.uid() IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM public.trade_unlocks u
          WHERE u.trade_id = t.id AND u.user_id = auth.uid()
        )
      )
      OR public._feed_pending_setup_expired(
        t.created_at, t.scanned_at, t.trade_type, t.timeframe,
        t.management_next_check, t.entry, t.pending_order_type,
        t.pending_entry, t.pending_sl, t.pending_tp
      )
    )
    THEN t.tp3
    ELSE NULL::numeric
  END AS tp3,
  t.status,
  t.score,
  t.confidence_pct,
  t.unlock_cost,
  t.likes_count,
  t.comments_count,
  t.trade_type,
  t.created_at,
  CASE
    WHEN auth.uid() IS NOT NULL AND t.user_id = auth.uid() THEN t.image_url
    ELSE NULL::text
  END AS image_url,
  CASE
    WHEN (
      (auth.uid() IS NOT NULL AND t.user_id = auth.uid())
      OR (
        auth.uid() IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM public.trade_unlocks u
          WHERE u.trade_id = t.id AND u.user_id = auth.uid()
        )
      )
      OR public._feed_pending_setup_expired(
        t.created_at, t.scanned_at, t.trade_type, t.timeframe,
        t.management_next_check, t.entry, t.pending_order_type,
        t.pending_entry, t.pending_sl, t.pending_tp
      )
    )
    THEN t.direction
    ELSE NULL::text
  END AS direction,
  t.settled_at,
  t.settlement_verified,
  CASE
    WHEN (
      (auth.uid() IS NOT NULL AND t.user_id = auth.uid())
      OR (
        auth.uid() IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM public.trade_unlocks u
          WHERE u.trade_id = t.id AND u.user_id = auth.uid()
        )
      )
      OR public._feed_pending_setup_expired(
        t.created_at, t.scanned_at, t.trade_type, t.timeframe,
        t.management_next_check, t.entry, t.pending_order_type,
        t.pending_entry, t.pending_sl, t.pending_tp
      )
    )
    THEN t.pending_order_type
    ELSE NULL::text
  END AS pending_order_type,
  CASE
    WHEN (
      (auth.uid() IS NOT NULL AND t.user_id = auth.uid())
      OR (
        auth.uid() IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM public.trade_unlocks u
          WHERE u.trade_id = t.id AND u.user_id = auth.uid()
        )
      )
      OR public._feed_pending_setup_expired(
        t.created_at, t.scanned_at, t.trade_type, t.timeframe,
        t.management_next_check, t.entry, t.pending_order_type,
        t.pending_entry, t.pending_sl, t.pending_tp
      )
    )
    THEN t.pending_entry
    ELSE NULL::numeric
  END AS pending_entry,
  CASE
    WHEN (
      (auth.uid() IS NOT NULL AND t.user_id = auth.uid())
      OR (
        auth.uid() IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM public.trade_unlocks u
          WHERE u.trade_id = t.id AND u.user_id = auth.uid()
        )
      )
      OR public._feed_pending_setup_expired(
        t.created_at, t.scanned_at, t.trade_type, t.timeframe,
        t.management_next_check, t.entry, t.pending_order_type,
        t.pending_entry, t.pending_sl, t.pending_tp
      )
    )
    THEN t.pending_sl
    ELSE NULL::numeric
  END AS pending_sl,
  CASE
    WHEN (
      (auth.uid() IS NOT NULL AND t.user_id = auth.uid())
      OR (
        auth.uid() IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM public.trade_unlocks u
          WHERE u.trade_id = t.id AND u.user_id = auth.uid()
        )
      )
      OR public._feed_pending_setup_expired(
        t.created_at, t.scanned_at, t.trade_type, t.timeframe,
        t.management_next_check, t.entry, t.pending_order_type,
        t.pending_entry, t.pending_sl, t.pending_tp
      )
    )
    THEN t.pending_tp
    ELSE NULL::numeric
  END AS pending_tp,
  CASE
    WHEN auth.uid() IS NOT NULL AND t.user_id = auth.uid() THEN t.pending_lot_size
    ELSE NULL::numeric
  END AS pending_lot_size,
  CASE
    WHEN (
      (auth.uid() IS NOT NULL AND t.user_id = auth.uid())
      OR (
        auth.uid() IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM public.trade_unlocks u
          WHERE u.trade_id = t.id AND u.user_id = auth.uid()
        )
      )
      OR public._feed_pending_setup_expired(
        t.created_at, t.scanned_at, t.trade_type, t.timeframe,
        t.management_next_check, t.entry, t.pending_order_type,
        t.pending_entry, t.pending_sl, t.pending_tp
      )
    )
    THEN t.management_next_check
    ELSE NULL::text
  END AS management_next_check,
  t.trigger_verified,
  CASE
    WHEN (
      (auth.uid() IS NOT NULL AND t.user_id = auth.uid())
      OR (
        auth.uid() IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM public.trade_unlocks u
          WHERE u.trade_id = t.id AND u.user_id = auth.uid()
        )
      )
      OR public._feed_pending_setup_expired(
        t.created_at, t.scanned_at, t.trade_type, t.timeframe,
        t.management_next_check, t.entry, t.pending_order_type,
        t.pending_entry, t.pending_sl, t.pending_tp
      )
    )
    THEN t.trigger_note
    ELSE NULL::text
  END AS trigger_note,
  t.triggered_at,
  t.source,
  t.manual_note,
  t.gates_passed,
  t.risk_reward_ratio,
  t.entry_window_minutes,
  t.resolution_deadline_at,
  t.unresolved,
  t.scanned_at,
  t.execution_state,
  t.execution_updated_at,
  t.user_outcome,
  t.outcome_target,
  t.outcome_platform,
  t.outcome_provenance,
  t.outcome_reported_at,
  t.verification_method,
  t.settlement_note,
  COALESCE(NULLIF(pg_catalog.btrim(t.settlement_proof_path), '') IS NOT NULL, false) AS has_settlement_proof,
  COALESCE((t.scan_audit ->> 'request_context') = 'additional_entry', false) AS is_additional_entry,
  (t.pending_order_type IS NOT NULL AND t.entry IS NULL) AS is_pending_setup,
  CASE
    WHEN t.pending_order_type IS NOT NULL AND t.entry IS NULL AND t.pending_order_type ~* 'limit' THEN 'LIMIT'::text
    WHEN t.pending_order_type IS NOT NULL AND t.entry IS NULL AND t.pending_order_type ~* 'stop' THEN 'STOP'::text
    ELSE NULL::text
  END AS pending_order_kind,
  (
    (t.entry IS NOT NULL AND t.sl IS NOT NULL AND t.tp IS NOT NULL)
    OR (t.pending_entry IS NOT NULL AND t.pending_sl IS NOT NULL AND t.pending_tp IS NOT NULL)
  ) AS has_entry_levels,
  (t.sl IS NOT NULL OR t.pending_sl IS NOT NULL) AS has_sl_level,
  (t.tp IS NOT NULL OR t.pending_tp IS NOT NULL) AS has_tp_level
FROM public.trades t
WHERE t.shared = true
  AND t.unpublished_at IS NULL
  AND (auth.uid() IS NULL OR public.auth_not_deleting());

REVOKE ALL ON public.feed_trades_public FROM PUBLIC;
GRANT SELECT ON public.feed_trades_public TO anon, authenticated, service_role;
