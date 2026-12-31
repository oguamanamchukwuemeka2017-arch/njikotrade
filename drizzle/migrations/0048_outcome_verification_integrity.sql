-- ============================================================================
-- Migration 0048: Workstream B1 & B2 — Outcome Verification & Leaderboard Integrity
-- Policy: Option B2-B (Non-destructive transition)
--   - Preserves ALL historical trades rows, provenance values, and risk settings.
--   - Distinguishes independently verified outcomes ('screenshot_verified' /
--     legacy 'screenshot') from eligible pre-0018 legacy outcomes
--     (outcome_provenance IS NULL AND verification_method = 'admin_review'),
--     post-0018 admin_reviewed overrides, user_reported outcomes, unverified
--     outcomes, and invalid non-entry / untriggered pending records.
--   - Blocks non-entry scans (management, WAIT, CONDITIONAL, NEUTRAL, invalidated,
--     execution-withheld advisories, missing-level AI scans) from WIN/LOSS/BE/IN_TRADE.
--   - Requires pending setup fill confirmation before WIN/LOSS/BE settlement.
--   - Preserves Binary outcomes and manual journal trades.
--   - Excludes unreliable risk_per_trade_pct (>10 or <=0) from realized ROI while
--     providing a clearly labelled normalized 1% estimate in breakdown RPCs.
-- ============================================================================

-- 1. Canonical entry-settlement eligibility check (reused across RPCs + stats + UI mirror)
CREATE OR REPLACE FUNCTION public.is_trade_eligible_for_entry_settlement(
  _scan_mode text,
  _trade_bias text,
  _invalidation_triggered boolean,
  _source text,
  _trade_type text,
  _direction text,
  _entry numeric,
  _sl numeric,
  _tp numeric,
  _tp1 numeric,
  _tp2 numeric,
  _pending_order_type text,
  _pending_entry numeric,
  _pending_sl numeric,
  _pending_tp numeric,
  _scan_audit jsonb
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'public'
AS $function$
DECLARE
  _mode text := lower(btrim(coalesce(_scan_mode, '')));
  _bias text := upper(btrim(coalesce(_trade_bias, '')));
  _src text := lower(btrim(coalesce(_source, 'ai')));
  _ttype text := lower(btrim(coalesce(_trade_type, '')));
  _dir text := nullif(btrim(coalesce(_direction, '')), '');
  _exec_status text := upper(coalesce(
    _scan_audit->>'execution_status',
    _scan_audit->'decision'->>'execution_status',
    ''
  ));
  _is_manual boolean := (_src LIKE '%manual%' OR _mode = 'manual');
  _is_binary boolean := (_ttype = 'binary');
  _has_entry_levels boolean := (
    _entry IS NOT NULL AND _entry > 0
    AND _sl IS NOT NULL AND _sl > 0
    AND (
      (_tp IS NOT NULL AND _tp > 0)
      OR (_tp1 IS NOT NULL AND _tp1 > 0)
      OR (_tp2 IS NOT NULL AND _tp2 > 0)
    )
  );
  _has_pending_levels boolean := (
    nullif(btrim(coalesce(_pending_order_type, '')), '') IS NOT NULL
    AND _pending_entry IS NOT NULL AND _pending_entry > 0
    AND _pending_sl IS NOT NULL AND _pending_sl > 0
    AND (
      (_pending_tp IS NOT NULL AND _pending_tp > 0)
      OR (_tp2 IS NOT NULL AND _tp2 > 0)
      OR (_tp IS NOT NULL AND _tp > 0)
    )
  );
BEGIN
  IF _mode = 'management' THEN
    RETURN false;
  END IF;

  IF coalesce(_invalidation_triggered, false) THEN
    RETURN false;
  END IF;

  IF _bias ~ '^(WAIT|NO[_ ]?TRADE|CONDITIONAL|NEUTRAL)($|[^A-Z])' THEN
    RETURN false;
  END IF;

  IF _exec_status ~ '(WITHHELD|BLOCKED|ADVISORY|WAIT|NO_TRADE)' THEN
    RETURN false;
  END IF;

  IF _is_binary THEN
    RETURN _dir IS NOT NULL;
  END IF;

  IF _is_manual THEN
    RETURN true;
  END IF;

  RETURN _has_entry_levels OR _has_pending_levels;
END;
$function$;

-- 2. Pending setup confirmation helper: pending setups require confirmed execution before WIN/LOSS/BE
CREATE OR REPLACE FUNCTION public.is_pending_setup_confirmed(
  _source text,
  _pending_order_type text,
  _entry numeric,
  _sl numeric,
  _tp numeric,
  _tp1 numeric,
  _tp2 numeric,
  _execution_state text,
  _triggered_at timestamptz,
  _trigger_verified boolean
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN lower(coalesce(_source, 'ai')) LIKE '%manual%' THEN true
    WHEN nullif(btrim(coalesce(_pending_order_type, '')), '') IS NULL THEN true
    WHEN _triggered_at IS NOT NULL THEN true
    WHEN upper(coalesce(_execution_state, 'OPEN')) = 'IN_TRADE' THEN true
    WHEN coalesce(_trigger_verified, false) = true THEN true
    -- Legacy pre-trigger-tracking rows where pending fill levels were promoted directly to entry/sl/tp
    WHEN _entry IS NOT NULL AND _entry > 0 AND _sl IS NOT NULL AND _sl > 0
         AND coalesce(_tp2, _tp1, _tp, 0) > 0 THEN true
    ELSE false
  END;
$function$;

-- 3. Stats eligibility functions
-- Preserves 5-arg signature for backwards callers while enforcing Option B2-B provenance:
--   - Independently verified: outcome_provenance = 'screenshot_verified' OR (outcome_provenance IS NULL AND verification_method = 'screenshot')
--   - Eligible legacy (Option B2-B transition): outcome_provenance IS NULL AND verification_method = 'admin_review'
--   - Excludes: user_reported, self_reported, post-0018 admin_reviewed overrides, unverified rows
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
        AND _verification_method IN ('screenshot', 'admin_review')
      )
    );
$function$;

-- Full-row eligibility check adding B1 entry + pending-fill validation for stats & rankings
CREATE OR REPLACE FUNCTION public.is_trade_eligible_for_stats_row(_t public.trades)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $function$
  SELECT
    public.is_trade_verified_for_stats(
      _t.status,
      _t.settled_at,
      _t.settlement_verified,
      _t.outcome_provenance,
      _t.verification_method
    )
    AND public.is_trade_eligible_for_entry_settlement(
      _t.scan_mode,
      _t.trade_bias,
      _t.invalidation_triggered,
      _t.source,
      _t.trade_type,
      _t.direction,
      _t.entry,
      _t.sl,
      _t.tp,
      _t.tp1,
      _t.tp2,
      _t.pending_order_type,
      _t.pending_entry,
      _t.pending_sl,
      _t.pending_tp,
      _t.scan_audit
    )
    AND public.is_pending_setup_confirmed(
      _t.source,
      _t.pending_order_type,
      _t.entry,
      _t.sl,
      _t.tp,
      _t.tp1,
      _t.tp2,
      _t.execution_state,
      _t.triggered_at,
      _t.trigger_verified
    );
$function$;

-- 4. Hardened recompute_creator_stats:
--   - Counts ONLY eligible Option B2-B outcomes (independently verified + eligible legacy).
--   - Preserves original profiles.risk_per_trade_pct for auditing without overwriting it.
--   - Excludes unreliable risk configs (<= 0 or > 10) from realized profiles.roi / max_drawdown (0),
--     while valid configs use bounded [0.1, 10] risk (defaulting NULL to 1%) and bounded R.
CREATE OR REPLACE FUNCTION public.recompute_creator_stats(_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _settled int := 0;
  _wins int := 0;
  _streak int := 0;
  _raw_risk numeric;
  _unreliable_risk boolean := false;
  _risk numeric := 1;
  _equity numeric := 0;
  _peak numeric := 0;
  _maxdd numeric := 0;
  _dd numeric := 0;
  _r numeric := 0;
  _rec record;
BEGIN
  IF _user_id IS NULL THEN
    RETURN;
  END IF;

  SELECT
    count(*) FILTER (WHERE t.status IN ('WIN', 'LOSS', 'BE') AND public.is_trade_eligible_for_stats_row(t)),
    count(*) FILTER (WHERE t.status = 'WIN' AND public.is_trade_eligible_for_stats_row(t))
  INTO _settled, _wins
  FROM public.trades t
  WHERE t.user_id = _user_id;

  FOR _rec IN
    SELECT t.status
    FROM public.trades t
    WHERE t.user_id = _user_id
      AND public.is_trade_eligible_for_stats_row(t)
      AND t.status IN ('WIN', 'LOSS')
    ORDER BY coalesce(t.settled_at, t.created_at) DESC, t.id DESC
  LOOP
    IF _rec.status = 'WIN' THEN
      _streak := _streak + 1;
    ELSE
      EXIT;
    END IF;
  END LOOP;

  SELECT risk_per_trade_pct INTO _raw_risk FROM public.profiles WHERE id = _user_id;
  _unreliable_risk := (_raw_risk IS NOT NULL AND (_raw_risk <= 0 OR _raw_risk > 10));

  IF NOT _unreliable_risk THEN
    _risk := coalesce(_raw_risk, 1);
    IF _risk < 0.1 THEN
      _risk := 0.1;
    END IF;

    FOR _rec IN
      SELECT t.status, t.result_r, t.risk_reward_ratio
      FROM public.trades t
      WHERE t.user_id = _user_id
        AND public.is_trade_eligible_for_stats_row(t)
      ORDER BY coalesce(t.settled_at, t.created_at) ASC, t.id ASC
    LOOP
      _r := CASE
        WHEN _rec.status = 'WIN' THEN least(greatest(coalesce(nullif(_rec.result_r, 0), _rec.risk_reward_ratio, 1.5), 0.1), 10.0)
        WHEN _rec.status = 'LOSS' THEN greatest(least(coalesce(nullif(_rec.result_r, 0), -1.0), -0.1), -5.0)
        ELSE 0
      END;
      _equity := _equity + (_r * _risk);
      IF _equity > _peak THEN _peak := _equity; END IF;
      _dd := (_peak - _equity) / nullif(100 + _peak, 0) * 100;
      IF _dd > _maxdd THEN _maxdd := _dd; END IF;
    END LOOP;
  END IF;

  UPDATE public.profiles
  SET settled_trades = coalesce(_settled, 0),
      win_rate = CASE WHEN coalesce(_settled, 0) > 0
                      THEN round((_wins::numeric * 100) / _settled, 1)
                      ELSE 0 END,
      win_streak = _streak,
      roi = CASE WHEN _unreliable_risk THEN 0 ELSE round(_equity, 2) END,
      max_drawdown = CASE WHEN _unreliable_risk THEN 0 ELSE round(_maxdd, 2) END
  WHERE id = _user_id;
END;
$function$;

-- 5. Column-scoped validation trigger for future writes to profiles.risk_per_trade_pct
-- Preserves existing out-of-range rows untouched and allows unrelated profile updates.
CREATE OR REPLACE FUNCTION public.validate_risk_per_trade_pct()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.risk_per_trade_pct IS NOT NULL AND (NEW.risk_per_trade_pct < 0.1 OR NEW.risk_per_trade_pct > 10) THEN
    RAISE EXCEPTION 'risk_per_trade_pct_out_of_range'
      USING DETAIL = 'risk_per_trade_pct must be between 0.1 and 10.0 percent.';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_profiles_validate_risk_per_trade_pct ON public.profiles;
CREATE TRIGGER trg_profiles_validate_risk_per_trade_pct
BEFORE INSERT OR UPDATE OF risk_per_trade_pct ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.validate_risk_per_trade_pct();

-- 6. Hardened report_trade_outcome RPC (preserves exact 0032 exception/return contracts)
CREATE OR REPLACE FUNCTION public.report_trade_outcome(
  _trade_id uuid,
  _user_id uuid,
  _action text,
  _proof_path text DEFAULT NULL::text,
  _note text DEFAULT NULL::text,
  _outcome_target text DEFAULT NULL::text,
  _outcome_platform text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _trade public.trades%ROWTYPE;
  _audit_tp1 numeric;
  _audit_tp2 numeric;
  _audit_tp3 numeric;
  _eff_tp1 numeric;
  _eff_tp2 numeric;
  _eff_tp3 numeric;
  _single_legacy_tp numeric;
  _has_tp1 boolean;
  _has_tp2 boolean;
  _has_tp3 boolean;
  _has_legacy_target boolean;
  _clean_note text := NULLIF(left(btrim(COALESCE(_note, '')), 300), '');
  _clean_proof text := NULLIF(btrim(COALESCE(_proof_path, '')), '');
  _clean_target text := NULLIF(upper(btrim(COALESCE(_outcome_target, ''))), '');
  _clean_platform text := NULLIF(upper(btrim(COALESCE(_outcome_platform, ''))), '');
  _now timestamptz := now();
  _next_exec text;
BEGIN
  IF _user_id IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF _action NOT IN ('OPEN', 'IN_TRADE', 'WIN', 'LOSS', 'BE', 'VOID') THEN
    RAISE EXCEPTION 'invalid_outcome_action';
  END IF;

  IF _clean_target IS NOT NULL AND _clean_target NOT IN ('TP1', 'TP2', 'TP3', 'TARGET', 'MANUAL') THEN
    RAISE EXCEPTION 'invalid_outcome_target';
  END IF;

  IF _clean_platform IS NOT NULL AND _clean_platform NOT IN ('MT5', 'MT4', 'TRADINGVIEW', 'OTHER') THEN
    RAISE EXCEPTION 'invalid_outcome_platform';
  END IF;

  IF _action IN ('OPEN', 'IN_TRADE') THEN
    IF _clean_proof IS NOT NULL THEN
      RAISE EXCEPTION 'proof_not_allowed_for_execution_state';
    END IF;
    IF _clean_target IS NOT NULL THEN
      RAISE EXCEPTION 'outcome_target_not_allowed';
    END IF;
    IF _clean_platform IS NOT NULL THEN
      RAISE EXCEPTION 'outcome_platform_not_allowed';
    END IF;
  ELSIF _action <> 'WIN' AND _clean_target IS NOT NULL THEN
    RAISE EXCEPTION 'outcome_target_not_allowed';
  END IF;

  SELECT *
  INTO _trade
  FROM public.trades
  WHERE id = _trade_id
  FOR UPDATE;

  IF NOT FOUND OR _trade.user_id IS NULL THEN
    RAISE EXCEPTION 'trade_not_found';
  END IF;
  IF _trade.user_id <> _user_id THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF _trade.settled_at IS NOT NULL
     OR _trade.user_outcome IS NOT NULL
     OR upper(coalesce(_trade.status, '')) IN ('WIN', 'LOSS', 'BE', 'VOID') THEN
    RAISE EXCEPTION 'already_settled';
  END IF;

  -- B1 guard: block non-entry scans from WIN / LOSS / BE / IN_TRADE while permitting VOID dismissal
  IF _action IN ('IN_TRADE', 'WIN', 'LOSS', 'BE') THEN
    IF NOT public.is_trade_eligible_for_entry_settlement(
      _trade.scan_mode,
      _trade.trade_bias,
      _trade.invalidation_triggered,
      _trade.source,
      _trade.trade_type,
      _trade.direction,
      _trade.entry,
      _trade.sl,
      _trade.tp,
      _trade.tp1,
      _trade.tp2,
      _trade.pending_order_type,
      _trade.pending_entry,
      _trade.pending_sl,
      _trade.pending_tp,
      _trade.scan_audit
    ) THEN
      RAISE EXCEPTION 'non_entry_trade_not_settleable';
    END IF;
  END IF;

  -- B1 guard: pending setups require fill confirmation (IN_TRADE / trigger) before WIN / LOSS / BE
  IF _action IN ('WIN', 'LOSS', 'BE') THEN
    IF NOT public.is_pending_setup_confirmed(
      _trade.source,
      _trade.pending_order_type,
      _trade.entry,
      _trade.sl,
      _trade.tp,
      _trade.tp1,
      _trade.tp2,
      _trade.execution_state,
      _trade.triggered_at,
      _trade.trigger_verified
    ) THEN
      RAISE EXCEPTION 'pending_execution_unconfirmed';
    END IF;
  END IF;

  IF _action IN ('OPEN', 'IN_TRADE') THEN
    IF _action = 'OPEN' AND _trade.execution_state = 'IN_TRADE' THEN
      RAISE EXCEPTION 'invalid_state_transition';
    END IF;

    IF _action = 'IN_TRADE' AND nullif(btrim(coalesce(_trade.pending_order_type, '')), '') IS NOT NULL THEN
      UPDATE public.trades
      SET execution_state = 'IN_TRADE',
          execution_updated_at = _now,
          entry = coalesce(entry, pending_entry),
          sl = coalesce(sl, pending_sl),
          tp = coalesce(tp, pending_tp),
          triggered_at = coalesce(triggered_at, _now)
      WHERE id = _trade_id;
    ELSE
      UPDATE public.trades
      SET execution_state = _action,
          execution_updated_at = _now
      WHERE id = _trade_id;
    END IF;

    RETURN jsonb_build_object(
      'trade_id', _trade_id,
      'execution_state', _action,
      'status', _trade.status,
      'user_outcome', NULL,
      'outcome_target', NULL,
      'outcome_platform', NULL,
      'outcome_provenance', NULL,
      'outcome_reported_at', NULL,
      'settlement_proof_path', NULL,
      'settlement_verified', false
    );
  END IF;

  IF _action = 'VOID'
     AND _trade.execution_state = 'IN_TRADE'
     AND _clean_note IS NOT NULL
     AND _clean_note ~* '(didn''?t take|did not take|not taken)' THEN
    RAISE EXCEPTION 'did_not_take_blocked_in_trade';
  END IF;

  IF _action = 'WIN' AND _clean_target IS NOT NULL AND _clean_target <> 'MANUAL' THEN
    _audit_tp1 := CASE
      WHEN _trade.scan_audit IS NOT NULL AND btrim(COALESCE(_trade.scan_audit->>'tp1', '')) ~ '^[0-9]+(\.[0-9]+)?$'
        THEN btrim(_trade.scan_audit->>'tp1')::numeric
      ELSE NULL
    END;
    _audit_tp2 := CASE
      WHEN _trade.scan_audit IS NOT NULL AND btrim(COALESCE(_trade.scan_audit->>'tp2', '')) ~ '^[0-9]+(\.[0-9]+)?$'
        THEN btrim(_trade.scan_audit->>'tp2')::numeric
      ELSE NULL
    END;
    _audit_tp3 := CASE
      WHEN _trade.scan_audit IS NOT NULL AND btrim(COALESCE(_trade.scan_audit->>'tp3', '')) ~ '^[0-9]+(\.[0-9]+)?$'
        THEN btrim(_trade.scan_audit->>'tp3')::numeric
      ELSE NULL
    END;

    _eff_tp1 := COALESCE(_trade.tp1, _audit_tp1);
    _eff_tp2 := COALESCE(_trade.tp2, _audit_tp2);
    _eff_tp3 := COALESCE(_trade.tp3, _audit_tp3);

    _has_tp1 := (_eff_tp1 IS NOT NULL AND _eff_tp1 > 0);
    _has_tp2 := (_eff_tp2 IS NOT NULL AND _eff_tp2 > 0);
    _has_tp3 := (_eff_tp3 IS NOT NULL AND _eff_tp3 > 0);

    _single_legacy_tp := CASE
      WHEN NOT _has_tp1
       AND NOT _has_tp2
       AND NOT _has_tp3
       AND COALESCE(_trade.tp, _trade.pending_tp) IS NOT NULL
       AND COALESCE(_trade.tp, _trade.pending_tp) > 0
      THEN COALESCE(_trade.tp, _trade.pending_tp)
      ELSE NULL
    END;
    _has_legacy_target := (_single_legacy_tp IS NOT NULL);

    IF (_clean_target = 'TP1' AND NOT _has_tp1)
       OR (_clean_target = 'TP2' AND NOT _has_tp2)
       OR (_clean_target = 'TP3' AND NOT _has_tp3)
       OR (_clean_target = 'TARGET' AND NOT _has_legacy_target) THEN
      RAISE EXCEPTION 'outcome_target_unavailable';
    END IF;
  END IF;

  IF _clean_proof IS NOT NULL THEN
    IF NOT public.is_valid_trade_proof_path(_user_id, _trade_id, _clean_proof) THEN
      RAISE EXCEPTION 'invalid_proof_path';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('trade_proof:' || _clean_proof, 0));
    IF EXISTS (
      SELECT 1 FROM public.trades
      WHERE id <> _trade_id
        AND (
          settlement_proof_path = _clean_proof
          OR trigger_proof_path = _clean_proof
          OR image_url = _clean_proof
        )
    ) THEN
      RAISE EXCEPTION 'proof_already_used';
    END IF;
  END IF;

  _next_exec := CASE
    WHEN _action IN ('WIN', 'LOSS', 'BE') THEN 'IN_TRADE'
    ELSE COALESCE(_trade.execution_state, 'OPEN')
  END;

  BEGIN
    UPDATE public.trades
    SET status = _action,
        execution_state = _next_exec,
        execution_updated_at = _now,
        user_outcome = _action,
        outcome_target = CASE WHEN _action = 'WIN' THEN _clean_target ELSE NULL END,
        outcome_platform = _clean_platform,
        outcome_provenance = 'user_reported',
        outcome_reported_at = _now,
        outcome_reported_by = _user_id,
        settled_at = _now,
        closed_at = COALESCE(closed_at, _now),
        settlement_verified = false,
        verification_method = 'user_reported',
        settlement_proof_path = _clean_proof,
        settlement_note = _clean_note,
        unresolved = false
    WHERE id = _trade_id;
  EXCEPTION
    WHEN unique_violation THEN
      RAISE EXCEPTION 'proof_already_used';
  END;

  UPDATE public.profiles p
    SET unresolved_trades = COALESCE((
      SELECT count(*) FROM public.trades t
      WHERE t.user_id = p.id AND t.unresolved AND t.settled_at IS NULL
    ), 0)
  WHERE p.id = _user_id;

  RETURN jsonb_build_object(
    'trade_id', _trade_id,
    'execution_state', _next_exec,
    'status', _action,
    'user_outcome', _action,
    'outcome_target', CASE WHEN _action = 'WIN' THEN _clean_target ELSE NULL END,
    'outcome_platform', _clean_platform,
    'outcome_provenance', 'user_reported',
    'outcome_reported_at', _now,
    'settlement_proof_path', _clean_proof,
    'settlement_verified', false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.report_trade_outcome(uuid, uuid, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.report_trade_outcome(uuid, uuid, text, text, text, text, text) TO service_role;

-- 7. Hardened settle_trade_verified RPC (preserves 0018 contract + adds B1 entry & pending-fill guards)
CREATE OR REPLACE FUNCTION public.settle_trade_verified(
  _trade_id uuid,
  _user_id uuid,
  _result text,
  _verified boolean DEFAULT false,
  _proof_path text DEFAULT NULL::text,
  _note text DEFAULT NULL::text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _trade public.trades%ROWTYPE;
  _now timestamptz := now();
  _clean_proof text := NULLIF(btrim(COALESCE(_proof_path, '')), '');
  _clean_note text := NULLIF(btrim(COALESCE(_note, '')), '');
  _is_verified boolean := (_verified IS TRUE AND _result IN ('WIN', 'LOSS', 'BE'));
BEGIN
  IF _user_id IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF _result NOT IN ('WIN', 'LOSS', 'BE', 'VOID') THEN
    RAISE EXCEPTION 'invalid_result';
  END IF;
  IF _result = 'WIN' AND _verified IS NOT TRUE THEN
    RAISE EXCEPTION 'win_requires_verified_screenshot';
  END IF;

  SELECT * INTO _trade FROM public.trades WHERE id = _trade_id FOR UPDATE;
  IF NOT FOUND OR _trade.user_id IS NULL THEN RAISE EXCEPTION 'trade_not_found'; END IF;
  IF _trade.user_id <> _user_id THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF _trade.settled_at IS NOT NULL THEN RAISE EXCEPTION 'already_settled'; END IF;

  IF _result IN ('WIN', 'LOSS', 'BE') THEN
    IF NOT public.is_trade_eligible_for_entry_settlement(
      _trade.scan_mode, _trade.trade_bias, _trade.invalidation_triggered,
      _trade.source, _trade.trade_type, _trade.direction, _trade.entry, _trade.sl,
      _trade.tp, _trade.tp1, _trade.tp2, _trade.pending_order_type,
      _trade.pending_entry, _trade.pending_sl, _trade.pending_tp, _trade.scan_audit
    ) THEN
      RAISE EXCEPTION 'non_entry_trade_not_settleable';
    END IF;
    IF NOT public.is_pending_setup_confirmed(
      _trade.source, _trade.pending_order_type, _trade.entry, _trade.sl,
      _trade.tp, _trade.tp1, _trade.tp2, _trade.execution_state,
      _trade.triggered_at, _trade.trigger_verified
    ) THEN
      RAISE EXCEPTION 'pending_execution_unconfirmed';
    END IF;
  END IF;

  IF _clean_proof IS NOT NULL THEN
    IF NOT (
      public.is_valid_trade_proof_path(_user_id, _trade_id, _clean_proof)
      OR (
        _clean_proof ~ ('^' || _user_id::text || '/[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(png|jpg|jpeg|webp)$')
        AND _clean_proof NOT LIKE '%..%'
      )
    ) THEN
      RAISE EXCEPTION 'invalid_proof_path';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('trade_proof:' || _clean_proof, 0));
    IF EXISTS (
      SELECT 1 FROM public.trades
      WHERE id <> _trade_id
        AND (
          settlement_proof_path = _clean_proof
          OR trigger_proof_path = _clean_proof
          OR image_url = _clean_proof
        )
    ) THEN
      RAISE EXCEPTION 'proof_already_used';
    END IF;
  END IF;

  UPDATE public.trades
  SET status = _result,
      execution_state = CASE WHEN _result IN ('WIN', 'LOSS', 'BE') THEN 'IN_TRADE' ELSE COALESCE(_trade.execution_state, 'OPEN') END,
      execution_updated_at = _now,
      user_outcome = _result,
      outcome_provenance = CASE WHEN _is_verified THEN 'screenshot_verified' ELSE 'user_reported' END,
      outcome_reported_at = _now,
      outcome_reported_by = _user_id,
      settled_at = _now,
      closed_at = COALESCE(closed_at, _now),
      settlement_verified = _is_verified,
      verification_method = CASE WHEN _is_verified THEN 'screenshot' ELSE 'user_reported' END,
      settlement_proof_path = COALESCE(_clean_proof, settlement_proof_path),
      settlement_note = COALESCE(_clean_note, settlement_note),
      unresolved = false
  WHERE id = _trade_id;

  PERFORM public.recompute_creator_stats(_user_id);

  UPDATE public.profiles p
    SET unresolved_trades = COALESCE((
      SELECT count(*) FROM public.trades t
      WHERE t.user_id = p.id AND t.unresolved AND t.settled_at IS NULL
    ), 0)
  WHERE p.id = _user_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.settle_trade_verified(uuid, uuid, text, boolean, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_trade_verified(uuid, uuid, text, boolean, text, text) TO service_role;

-- 8. Hardened set_trade_status (admin review respects entry eligibility for WIN/LOSS/BE)
CREATE OR REPLACE FUNCTION public.set_trade_status(
  _trade_id uuid,
  _status text,
  _actor_user_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _actor uuid := COALESCE(_actor_user_id, auth.uid());
  _trade public.trades%ROWTYPE;
  _is_final boolean := _status IN ('WIN', 'LOSS', 'BE', 'VOID');
  _now timestamptz := now();
BEGIN
  IF _actor IS NULL OR NOT public.has_role(_actor, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF _status NOT IN ('PENDING', 'WIN', 'LOSS', 'BE', 'VOID', 'OPEN') THEN
    RAISE EXCEPTION 'invalid_status';
  END IF;

  SELECT * INTO _trade FROM public.trades WHERE id = _trade_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'trade_not_found';
  END IF;

  IF _status IN ('WIN', 'LOSS', 'BE') THEN
    IF NOT public.is_trade_eligible_for_entry_settlement(
      _trade.scan_mode, _trade.trade_bias, _trade.invalidation_triggered,
      _trade.source, _trade.trade_type, _trade.direction, _trade.entry, _trade.sl,
      _trade.tp, _trade.tp1, _trade.tp2, _trade.pending_order_type,
      _trade.pending_entry, _trade.pending_sl, _trade.pending_tp, _trade.scan_audit
    ) THEN
      RAISE EXCEPTION 'non_entry_trade_not_settleable';
    END IF;
  END IF;

  UPDATE public.trades
  SET status = _status,
      execution_state = CASE
        WHEN _status IN ('OPEN', 'PENDING') THEN 'OPEN'
        WHEN _status IN ('WIN', 'LOSS', 'BE') THEN 'IN_TRADE'
        ELSE execution_state
      END,
      execution_updated_at = _now,
      user_outcome = CASE WHEN _is_final THEN _status ELSE NULL END,
      outcome_target = CASE WHEN _status = 'WIN' THEN outcome_target ELSE NULL END,
      outcome_platform = CASE WHEN _is_final THEN outcome_platform ELSE NULL END,
      outcome_provenance = CASE WHEN _is_final THEN 'admin_reviewed' ELSE NULL END,
      outcome_reported_at = CASE WHEN _is_final THEN _now ELSE NULL END,
      outcome_reported_by = CASE WHEN _is_final THEN _actor ELSE NULL END,
      settled_at = CASE WHEN _is_final THEN COALESCE(settled_at, _now) ELSE NULL END,
      closed_at = CASE WHEN _is_final THEN COALESCE(closed_at, _now) ELSE NULL END,
      settlement_verified = CASE WHEN _is_final THEN true ELSE false END,
      verification_method = CASE WHEN _is_final THEN 'admin_review' ELSE NULL END,
      settlement_note = CASE
        WHEN _is_final THEN COALESCE(settlement_note, 'Verified by admin review')
        ELSE settlement_note
      END,
      unresolved = false
  WHERE id = _trade_id;

  IF _trade.user_id IS NOT NULL THEN
    PERFORM public.recompute_creator_stats(_trade.user_id);
  END IF;

  PERFORM public.record_admin_audit(
    _actor,
    'trade.status.override',
    'trades',
    _trade_id::text,
    'success',
    jsonb_build_object('status', _status, 'owner_id', _trade.user_id)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.set_trade_status(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_trade_status(uuid, text, uuid) TO service_role;

-- 9. Read-only breakdown RPC separating verified, eligible legacy, admin_reviewed,
--    user_reported, unverified, invalid non-entry/unconfirmed, and normalized vs excluded ROI.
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
        AND (t.outcome_provenance = 'screenshot_verified' OR (t.outcome_provenance IS NULL AND t.verification_method = 'screenshot'))
    )::int,
    count(*) FILTER (
      WHERE t.status = 'LOSS'
        AND public.is_trade_eligible_for_stats_row(t)
        AND (t.outcome_provenance = 'screenshot_verified' OR (t.outcome_provenance IS NULL AND t.verification_method = 'screenshot'))
    )::int,
    count(*) FILTER (
      WHERE t.status = 'BE'
        AND public.is_trade_eligible_for_stats_row(t)
        AND (t.outcome_provenance = 'screenshot_verified' OR (t.outcome_provenance IS NULL AND t.verification_method = 'screenshot'))
    )::int,
    count(*) FILTER (
      WHERE t.status = 'WIN'
        AND public.is_trade_eligible_for_stats_row(t)
        AND t.outcome_provenance IS NULL AND t.verification_method = 'admin_review'
    )::int,
    count(*) FILTER (
      WHERE t.status = 'LOSS'
        AND public.is_trade_eligible_for_stats_row(t)
        AND t.outcome_provenance IS NULL AND t.verification_method = 'admin_review'
    )::int,
    count(*) FILTER (
      WHERE t.status = 'BE'
        AND public.is_trade_eligible_for_stats_row(t)
        AND t.outcome_provenance IS NULL AND t.verification_method = 'admin_review'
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

-- 10. Non-destructive recompute across profiles with settled trades or non-zero stats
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
           AND t.status IN ('WIN', 'LOSS', 'BE')
       )
  LOOP
    PERFORM public.recompute_creator_stats(_p.id);
  END LOOP;
END
$$;
