-- INT-04B-1 (Stage 2A fix): Harden `public.feed_trades_public` grants and deletion fence
--
-- Fixes Supabase default ACLs and anon ACL check on `public.auth_not_deleting()` inside
-- `public.feed_trades_public`:
-- 1. Replaces `auth_not_deleting()` call with an equivalent owner-privileged subquery check
--    against `public.account_deletion_jobs` so `anon` callers can read public feed rows while
--    deletion-pending authenticated accounts remain blocked.
-- 2. Explicitly revokes non-SELECT privileges (`INSERT/UPDATE/DELETE/TRUNCATE/TRIGGER/REFERENCES`)
--    granted via default schema ACLs from `PUBLIC`, `anon`, and `authenticated`.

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
  AND (
    auth.uid() IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM public.account_deletion_jobs j WHERE j.user_id = auth.uid()
    )
  );

REVOKE ALL ON public.feed_trades_public FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.feed_trades_public TO anon, authenticated, service_role;
