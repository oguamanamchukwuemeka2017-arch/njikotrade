-- ============================================================================
-- Migration 0049: Workstream B3 — Strict Screenshot Verification & Legacy Admin Separation
-- Policy: Option B2-C + Leaderboard Option L1 (Non-destructive; NOT deployed without approval)
--   - Preserves ALL historical trades rows, provenance columns, comments, likes,
--     unlocks, audit logs, and profiles.risk_per_trade_pct untouched.
--   - Restricts public.is_trade_verified_for_stats strictly to independently
--     screenshot-verified closed entries ('screenshot_verified' or legacy
--     'screenshot'), excluding pre-0018 'admin_review' records from headline
--     settled_trades, win_rate, win_streak, roi, max_drawdown, and /leaderboard.
--   - Preserves legacy 'admin_review' valid-entry outcomes inside the separate
--     legacy_wins / legacy_losses / legacy_bes columns of
--     public.get_creator_outcome_breakdown(_user_id) for transparent inspection.
-- ============================================================================

-- 1. Restrict verified stats eligibility strictly to screenshot-verified outcomes
CREATE OR REPLACE FUNCTION public.is_trade_verified_for_stats(
  _status text,
  _settled_at timestamptz,
  _settlement_verified boolean,
  _outcome_provenance text,
  _verification_method text
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $function$
  SELECT
    _status IN ('WIN', 'LOSS', 'BE')
    AND _settled_at IS NOT NULL
    AND coalesce(_settlement_verified, false) = true
    AND (
      _outcome_provenance = 'screenshot_verified'
      OR (
        _outcome_provenance IS NULL
        AND _verification_method = 'screenshot'
      )
    );
$function$;

-- 2. Update breakdown RPC so legacy_wins/losses/bes continue surfacing preserved
--    pre-0018 admin_review valid entries explicitly while _norm_equity & verified_*
--    strictly reflect screenshot-verified outcomes only.
CREATE OR REPLACE FUNCTION public.get_creator_outcome_breakdown(_user_id uuid)
RETURNS TABLE (
  verified_wins int,
  verified_losses int,
  verified_bes int,
  legacy_wins int,
  legacy_losses int,
  legacy_bes int,
  admin_reviewed_count int,
  user_reported_wins int,
  user_reported_losses int,
  user_reported_bes int,
  user_reported_voids int,
  unverified_other_count int,
  invalid_non_entry_count int,
  roi_reliability text,
  stored_risk_per_trade_pct numeric,
  realized_roi_pct numeric,
  normalized_1pct_roi_pct numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _raw_risk numeric;
  _unreliable_risk boolean;
  _profile_roi numeric;
  _norm_equity numeric := 0;
  _rec record;
BEGIN
  IF _user_id IS NULL THEN
    RETURN;
  END IF;

  SELECT p.risk_per_trade_pct, p.roi
  INTO _raw_risk, _profile_roi
  FROM public.profiles p
  WHERE p.id = _user_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  _unreliable_risk := (_raw_risk IS NOT NULL AND (_raw_risk <= 0 OR _raw_risk > 10));

  FOR _rec IN
    SELECT t.status, t.result_r, t.risk_reward_ratio
    FROM public.trades t
    WHERE t.user_id = _user_id
      AND public.is_trade_eligible_for_stats_row(t)
    ORDER BY coalesce(t.settled_at, t.created_at) ASC, t.id ASC
  LOOP
    _norm_equity := _norm_equity + CASE
      WHEN _rec.status = 'WIN' THEN least(greatest(coalesce(nullif(_rec.result_r, 0), _rec.risk_reward_ratio, 1.5), 0.1), 10.0)
      WHEN _rec.status = 'LOSS' THEN greatest(least(coalesce(nullif(_rec.result_r, 0), -1.0), -0.1), -5.0)
      ELSE 0
    END;
  END LOOP;

  RETURN QUERY
  SELECT
    count(*) FILTER (
      WHERE t.status = 'WIN'
        AND public.is_trade_eligible_for_stats_row(t)
    )::int,
    count(*) FILTER (
      WHERE t.status = 'LOSS'
        AND public.is_trade_eligible_for_stats_row(t)
    )::int,
    count(*) FILTER (
      WHERE t.status = 'BE'
        AND public.is_trade_eligible_for_stats_row(t)
    )::int,
    count(*) FILTER (
      WHERE t.status = 'WIN'
        AND t.settled_at IS NOT NULL
        AND coalesce(t.settlement_verified, false) = true
        AND t.outcome_provenance IS NULL
        AND t.verification_method = 'admin_review'
        AND public.is_trade_eligible_for_entry_settlement(
              t.scan_mode, t.trade_bias, t.invalidation_triggered, t.source, t.trade_type,
              t.direction, t.entry, t.sl, t.tp, t.tp1, t.tp2, t.pending_order_type,
              t.pending_entry, t.pending_sl, t.pending_tp, t.scan_audit
            )
        AND public.is_pending_setup_confirmed(
              t.source, t.pending_order_type, t.entry, t.sl, t.tp, t.tp1, t.tp2,
              t.execution_state, t.triggered_at, t.trigger_verified
            )
    )::int,
    count(*) FILTER (
      WHERE t.status = 'LOSS'
        AND t.settled_at IS NOT NULL
        AND coalesce(t.settlement_verified, false) = true
        AND t.outcome_provenance IS NULL
        AND t.verification_method = 'admin_review'
        AND public.is_trade_eligible_for_entry_settlement(
              t.scan_mode, t.trade_bias, t.invalidation_triggered, t.source, t.trade_type,
              t.direction, t.entry, t.sl, t.tp, t.tp1, t.tp2, t.pending_order_type,
              t.pending_entry, t.pending_sl, t.pending_tp, t.scan_audit
            )
        AND public.is_pending_setup_confirmed(
              t.source, t.pending_order_type, t.entry, t.sl, t.tp, t.tp1, t.tp2,
              t.execution_state, t.triggered_at, t.trigger_verified
            )
    )::int,
    count(*) FILTER (
      WHERE t.status = 'BE'
        AND t.settled_at IS NOT NULL
        AND coalesce(t.settlement_verified, false) = true
        AND t.outcome_provenance IS NULL
        AND t.verification_method = 'admin_review'
        AND public.is_trade_eligible_for_entry_settlement(
              t.scan_mode, t.trade_bias, t.invalidation_triggered, t.source, t.trade_type,
              t.direction, t.entry, t.sl, t.tp, t.tp1, t.tp2, t.pending_order_type,
              t.pending_entry, t.pending_sl, t.pending_tp, t.scan_audit
            )
        AND public.is_pending_setup_confirmed(
              t.source, t.pending_order_type, t.entry, t.sl, t.tp, t.tp1, t.tp2,
              t.execution_state, t.triggered_at, t.trigger_verified
            )
    )::int,
    count(*) FILTER (
      WHERE t.status IN ('WIN', 'LOSS', 'BE')
        AND t.outcome_provenance = 'admin_reviewed'
        AND public.is_trade_eligible_for_entry_settlement(
              t.scan_mode, t.trade_bias, t.invalidation_triggered, t.source, t.trade_type,
              t.direction, t.entry, t.sl, t.tp, t.tp1, t.tp2, t.pending_order_type,
              t.pending_entry, t.pending_sl, t.pending_tp, t.scan_audit
            )
        AND public.is_pending_setup_confirmed(
              t.source, t.pending_order_type, t.entry, t.sl, t.tp, t.tp1, t.tp2,
              t.execution_state, t.triggered_at, t.trigger_verified
            )
    )::int,
    count(*) FILTER (
      WHERE t.status = 'WIN'
        AND NOT public.is_trade_eligible_for_stats_row(t)
        AND (t.outcome_provenance = 'user_reported' OR t.verification_method IN ('user_reported', 'self_reported'))
        AND public.is_trade_eligible_for_entry_settlement(
              t.scan_mode, t.trade_bias, t.invalidation_triggered, t.source, t.trade_type,
              t.direction, t.entry, t.sl, t.tp, t.tp1, t.tp2, t.pending_order_type,
              t.pending_entry, t.pending_sl, t.pending_tp, t.scan_audit
            )
        AND public.is_pending_setup_confirmed(
              t.source, t.pending_order_type, t.entry, t.sl, t.tp, t.tp1, t.tp2,
              t.execution_state, t.triggered_at, t.trigger_verified
            )
    )::int,
    count(*) FILTER (
      WHERE t.status = 'LOSS'
        AND NOT public.is_trade_eligible_for_stats_row(t)
        AND (t.outcome_provenance = 'user_reported' OR t.verification_method IN ('user_reported', 'self_reported'))
        AND public.is_trade_eligible_for_entry_settlement(
              t.scan_mode, t.trade_bias, t.invalidation_triggered, t.source, t.trade_type,
              t.direction, t.entry, t.sl, t.tp, t.tp1, t.tp2, t.pending_order_type,
              t.pending_entry, t.pending_sl, t.pending_tp, t.scan_audit
            )
        AND public.is_pending_setup_confirmed(
              t.source, t.pending_order_type, t.entry, t.sl, t.tp, t.tp1, t.tp2,
              t.execution_state, t.triggered_at, t.trigger_verified
            )
    )::int,
    count(*) FILTER (
      WHERE t.status = 'BE'
        AND NOT public.is_trade_eligible_for_stats_row(t)
        AND (t.outcome_provenance = 'user_reported' OR t.verification_method IN ('user_reported', 'self_reported'))
        AND public.is_trade_eligible_for_entry_settlement(
              t.scan_mode, t.trade_bias, t.invalidation_triggered, t.source, t.trade_type,
              t.direction, t.entry, t.sl, t.tp, t.tp1, t.tp2, t.pending_order_type,
              t.pending_entry, t.pending_sl, t.pending_tp, t.scan_audit
            )
        AND public.is_pending_setup_confirmed(
              t.source, t.pending_order_type, t.entry, t.sl, t.tp, t.tp1, t.tp2,
              t.execution_state, t.triggered_at, t.trigger_verified
            )
    )::int,
    count(*) FILTER (WHERE t.status = 'VOID')::int,
    count(*) FILTER (
      WHERE t.status IN ('WIN', 'LOSS', 'BE')
        AND NOT public.is_trade_eligible_for_stats_row(t)
        AND NOT (t.settled_at IS NOT NULL AND coalesce(t.settlement_verified, false) = true AND t.outcome_provenance IS NULL AND t.verification_method = 'admin_review')
        AND coalesce(t.outcome_provenance, '') <> 'admin_reviewed'
        AND NOT (t.outcome_provenance = 'user_reported' OR t.verification_method IN ('user_reported', 'self_reported'))
        AND public.is_trade_eligible_for_entry_settlement(
              t.scan_mode, t.trade_bias, t.invalidation_triggered, t.source, t.trade_type,
              t.direction, t.entry, t.sl, t.tp, t.tp1, t.tp2, t.pending_order_type,
              t.pending_entry, t.pending_sl, t.pending_tp, t.scan_audit
            )
        AND public.is_pending_setup_confirmed(
              t.source, t.pending_order_type, t.entry, t.sl, t.tp, t.tp1, t.tp2,
              t.execution_state, t.triggered_at, t.trigger_verified
            )
    )::int,
    count(*) FILTER (
      WHERE t.status IN ('WIN', 'LOSS', 'BE')
        AND NOT (
          public.is_trade_eligible_for_entry_settlement(
            t.scan_mode, t.trade_bias, t.invalidation_triggered, t.source, t.trade_type,
            t.direction, t.entry, t.sl, t.tp, t.tp1, t.tp2, t.pending_order_type,
            t.pending_entry, t.pending_sl, t.pending_tp, t.scan_audit
          )
          AND public.is_pending_setup_confirmed(
            t.source, t.pending_order_type, t.entry, t.sl, t.tp, t.tp1, t.tp2,
            t.execution_state, t.triggered_at, t.trigger_verified
          )
        )
    )::int,
    CASE
      WHEN _unreliable_risk THEN 'excluded_invalid_risk'
      WHEN _raw_risk IS NULL THEN 'default_unconfigured'
      ELSE 'valid_configured'
    END,
    CASE
      WHEN auth.uid() = _user_id OR public.has_role(auth.uid(), 'admin') THEN _raw_risk
      ELSE NULL
    END,
    CASE WHEN _unreliable_risk THEN NULL ELSE _profile_roi END,
    round(_norm_equity, 2)
  FROM public.trades t
  WHERE t.user_id = _user_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_creator_outcome_breakdown(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_creator_outcome_breakdown(uuid) TO anon, authenticated, service_role;

-- 3. Non-destructive recompute across affected profiles
DO $$
DECLARE
  _p record;
BEGIN
  FOR _p IN
    SELECT DISTINCT p.id
    FROM public.profiles p
    WHERE coalesce(p.settled_trades, 0) > 0
       OR coalesce(p.roi, 0) <> 0
       OR EXISTS (
         SELECT 1 FROM public.trades t
         WHERE t.user_id = p.id
           AND t.verification_method = 'admin_review'
       )
  LOOP
    PERFORM public.recompute_creator_stats(_p.id);
  END LOOP;
END
$$;
