-- Migration 0032: Durable Community Outcome Notification Deduplication & DB Outcome Guard
-- Additive index + atomic insert RPC + in-transaction IN_TRADE vs Didn't-take enforcement.
-- Preserves all unrelated notification types, existing customer notifications,
-- trading intelligence, Master Prompt v39.0, subscriptions, and Cron schedules.

-- 1. Partial unique index: at most one terminal outcome notification per (user_id, trade_id)
--    for 'settlement' and 'community_trade_outcome'. Unrelated notification types remain unrestricted.
CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_trade_outcome_user
  ON public.notifications (user_id, trade_id)
  WHERE trade_id IS NOT NULL
    AND type IN ('settlement', 'community_trade_outcome');

-- 2. Atomic batch notification insert RPC for concurrent Cloudflare Workers:
--    Inserts eligible recipients in one statement with ON CONFLICT DO NOTHING and returns only
--    the user_ids whose notification rows were newly inserted so callers push once per insert.
CREATE OR REPLACE FUNCTION public.insert_community_outcome_notifications(
  _user_ids uuid[],
  _actor_id uuid,
  _trade_id uuid,
  _type text,
  _title text,
  _body text,
  _url text
)
RETURNS TABLE(user_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
#variable_conflict use_column
BEGIN
  IF _trade_id IS NULL
     OR _user_ids IS NULL
     OR pg_catalog.cardinality(_user_ids) IS NULL
     OR pg_catalog.cardinality(_user_ids) = 0 THEN
    RETURN;
  END IF;

  IF _type NOT IN ('settlement', 'community_trade_outcome') THEN
    RAISE EXCEPTION 'invalid_notification_type';
  END IF;

  RETURN QUERY
  INSERT INTO public.notifications (
    user_id,
    actor_id,
    type,
    trade_id,
    title,
    body,
    url
  )
  SELECT DISTINCT
    u.uid,
    _actor_id,
    _type,
    _trade_id,
    _title,
    _body,
    _url
  FROM pg_catalog.unnest(_user_ids) AS u(uid)
  WHERE u.uid IS NOT NULL
  ON CONFLICT (user_id, trade_id)
    WHERE trade_id IS NOT NULL
      AND type IN ('settlement', 'community_trade_outcome')
    DO NOTHING
  RETURNING public.notifications.user_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.insert_community_outcome_notifications(uuid[], uuid, uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.insert_community_outcome_notifications(uuid[], uuid, uuid, text, text, text, text) TO service_role;

-- 3. Database-level enforcement of IN_TRADE vs Didn't-take-trade inside public.report_trade_outcome
--    using the row locked by SELECT ... FOR UPDATE, preserving legitimate cancellation/VOID,
--    WIN, LOSS, BE, and Still Running workflows.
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
  _owner uuid;
  _settled timestamptz;
  _existing_user_outcome text;
  _existing_status text;
  _existing_exec text;
  _tp1 numeric;
  _tp2 numeric;
  _tp3 numeric;
  _tp numeric;
  _pending_tp numeric;
  _scan_audit jsonb;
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

  SELECT
    user_id, settled_at, user_outcome, status, execution_state,
    tp1, tp2, tp3, tp, pending_tp, scan_audit
  INTO
    _owner, _settled, _existing_user_outcome, _existing_status, _existing_exec,
    _tp1, _tp2, _tp3, _tp, _pending_tp, _scan_audit
  FROM public.trades
  WHERE id = _trade_id
  FOR UPDATE;

  IF _owner IS NULL THEN RAISE EXCEPTION 'trade_not_found'; END IF;
  IF _owner <> _user_id THEN RAISE EXCEPTION 'forbidden'; END IF;

  IF _settled IS NOT NULL
     OR _existing_user_outcome IS NOT NULL
     OR _existing_status IN ('WIN', 'LOSS', 'BE', 'VOID') THEN
    RAISE EXCEPTION 'already_settled';
  END IF;

  IF _action IN ('OPEN', 'IN_TRADE') THEN
    IF _action = 'OPEN' AND _existing_exec = 'IN_TRADE' THEN
      RAISE EXCEPTION 'invalid_state_transition';
    END IF;

    UPDATE public.trades
    SET execution_state = _action,
        execution_updated_at = _now
    WHERE id = _trade_id;

    RETURN jsonb_build_object(
      'trade_id', _trade_id,
      'execution_state', _action,
      'status', _existing_status,
      'user_outcome', NULL,
      'outcome_target', NULL,
      'outcome_platform', NULL,
      'outcome_provenance', NULL,
      'outcome_reported_at', NULL,
      'settlement_proof_path', NULL,
      'settlement_verified', false
    );
  END IF;

  -- Enforce IN_TRADE vs Didn't take safeguard inside the locked transaction so UI or direct RPC
  -- callers cannot reclassify an executed Still Running setup as unexecuted ("Didn't take").
  -- Legitimate cancellations (VOID without a didn't-take note) remain permitted.
  IF _action = 'VOID'
     AND _existing_exec = 'IN_TRADE'
     AND _clean_note IS NOT NULL
     AND _clean_note ~* '(didn''?t take|did not take|not taken)' THEN
    RAISE EXCEPTION 'did_not_take_blocked_in_trade';
  END IF;

  IF _action = 'WIN' AND _clean_target IS NOT NULL AND _clean_target <> 'MANUAL' THEN
    _audit_tp1 := CASE
      WHEN _scan_audit IS NOT NULL AND btrim(COALESCE(_scan_audit->>'tp1', '')) ~ '^[0-9]+(\.[0-9]+)?$'
        THEN btrim(_scan_audit->>'tp1')::numeric
      ELSE NULL
    END;
    _audit_tp2 := CASE
      WHEN _scan_audit IS NOT NULL AND btrim(COALESCE(_scan_audit->>'tp2', '')) ~ '^[0-9]+(\.[0-9]+)?$'
        THEN btrim(_scan_audit->>'tp2')::numeric
      ELSE NULL
    END;
    _audit_tp3 := CASE
      WHEN _scan_audit IS NOT NULL AND btrim(COALESCE(_scan_audit->>'tp3', '')) ~ '^[0-9]+(\.[0-9]+)?$'
        THEN btrim(_scan_audit->>'tp3')::numeric
      ELSE NULL
    END;

    _eff_tp1 := COALESCE(_tp1, _audit_tp1);
    _eff_tp2 := COALESCE(_tp2, _audit_tp2);
    _eff_tp3 := COALESCE(_tp3, _audit_tp3);

    _has_tp1 := (_eff_tp1 IS NOT NULL AND _eff_tp1 > 0);
    _has_tp2 := (_eff_tp2 IS NOT NULL AND _eff_tp2 > 0);
    _has_tp3 := (_eff_tp3 IS NOT NULL AND _eff_tp3 > 0);

    _single_legacy_tp := CASE
      WHEN NOT _has_tp1
       AND NOT _has_tp2
       AND NOT _has_tp3
       AND COALESCE(_tp, _pending_tp) IS NOT NULL
       AND COALESCE(_tp, _pending_tp) > 0
      THEN COALESCE(_tp, _pending_tp)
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
    ELSE COALESCE(_existing_exec, 'OPEN')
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

  -- User-reported outcomes only update the pending-review counter; verified leaderboard metrics
  -- remain strictly restricted to screenshot_verified and admin_reviewed trades.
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
