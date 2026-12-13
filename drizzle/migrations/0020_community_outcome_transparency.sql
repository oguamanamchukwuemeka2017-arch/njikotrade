-- Phase 7E: Community Trade Outcome Transparency
-- Adds structured target (`tp1`, `tp2`, `tp3`), reported WIN target (`outcome_target`),
-- and optional evidence platform (`outcome_platform`) while preserving full
-- isolation between user-reported outcomes and verified creator statistics.

ALTER TABLE public.trades
  ADD COLUMN IF NOT EXISTS tp1 numeric,
  ADD COLUMN IF NOT EXISTS tp2 numeric,
  ADD COLUMN IF NOT EXISTS tp3 numeric,
  ADD COLUMN IF NOT EXISTS outcome_target text,
  ADD COLUMN IF NOT EXISTS outcome_platform text;

-- Backfill original setup targets only where present in scan_audit; never fabricate missing targets.
UPDATE public.trades
SET
  tp1 = CASE
    WHEN tp1 IS NULL
      AND btrim(COALESCE(scan_audit->>'tp1', '')) ~ '^[0-9]+(\.[0-9]+)?$'
      AND btrim(scan_audit->>'tp1')::numeric > 0
      THEN btrim(scan_audit->>'tp1')::numeric
    ELSE tp1
  END,
  tp2 = CASE
    WHEN tp2 IS NULL
      AND btrim(COALESCE(scan_audit->>'tp2', '')) ~ '^[0-9]+(\.[0-9]+)?$'
      AND btrim(scan_audit->>'tp2')::numeric > 0
      THEN btrim(scan_audit->>'tp2')::numeric
    ELSE tp2
  END,
  tp3 = CASE
    WHEN tp3 IS NULL
      AND btrim(COALESCE(scan_audit->>'tp3', '')) ~ '^[0-9]+(\.[0-9]+)?$'
      AND btrim(scan_audit->>'tp3')::numeric > 0
      THEN btrim(scan_audit->>'tp3')::numeric
    ELSE tp3
  END
WHERE scan_audit IS NOT NULL
  AND (
    (tp1 IS NULL AND scan_audit ? 'tp1')
    OR (tp2 IS NULL AND scan_audit ? 'tp2')
    OR (tp3 IS NULL AND scan_audit ? 'tp3')
  );

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.trades'::regclass
      AND conname = 'trades_outcome_target_check'
  ) THEN
    ALTER TABLE public.trades
      ADD CONSTRAINT trades_outcome_target_check
      CHECK (
        outcome_target IS NULL
        OR outcome_target = ANY (ARRAY['TP1'::text, 'TP2'::text, 'TP3'::text, 'TARGET'::text, 'MANUAL'::text])
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.trades'::regclass
      AND conname = 'trades_outcome_platform_check'
  ) THEN
    ALTER TABLE public.trades
      ADD CONSTRAINT trades_outcome_platform_check
      CHECK (
        outcome_platform IS NULL
        OR outcome_platform = ANY (ARRAY['MT5'::text, 'MT4'::text, 'TRADINGVIEW'::text, 'OTHER'::text])
      );
  END IF;
END $$;

-- Protect both existing outcome fields and Phase 7E structured target/platform/tp columns
-- against direct client REST mutation.
CREATE OR REPLACE FUNCTION public.guard_trade_outcome_fields()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.status IS NULL OR NEW.status NOT IN ('graded', 'OPEN', 'PENDING') THEN
        NEW.status := 'PENDING';
      END IF;
      NEW.execution_state := 'OPEN';
      NEW.execution_updated_at := COALESCE(NEW.execution_updated_at, now());
      NEW.user_outcome := NULL;
      NEW.outcome_provenance := NULL;
      NEW.outcome_reported_at := NULL;
      NEW.outcome_reported_by := NULL;
      NEW.outcome_target := NULL;
      NEW.outcome_platform := NULL;
      NEW.tp1 := NULL;
      NEW.tp2 := NULL;
      NEW.tp3 := NULL;
      IF NEW.scan_audit IS NOT NULL THEN
        NEW.scan_audit := NEW.scan_audit - 'tp1' - 'tp2' - 'tp3';
      END IF;
      NEW.settled_at := NULL;
      NEW.closed_at := NULL;
      NEW.settlement_verified := false;
      NEW.verification_method := NULL;
      NEW.settlement_proof_path := NULL;
      NEW.settlement_note := NULL;
      NEW.unresolved := false;
      NEW.unresolved_at := NULL;
      NEW.result_r := NULL;
      NEW.result_currency := NULL;
    ELSIF TG_OP = 'UPDATE' THEN
      NEW.status := OLD.status;
      NEW.execution_state := OLD.execution_state;
      NEW.execution_updated_at := OLD.execution_updated_at;
      NEW.user_outcome := OLD.user_outcome;
      NEW.outcome_provenance := OLD.outcome_provenance;
      NEW.outcome_reported_at := OLD.outcome_reported_at;
      NEW.outcome_reported_by := OLD.outcome_reported_by;
      NEW.outcome_target := OLD.outcome_target;
      NEW.outcome_platform := OLD.outcome_platform;
      NEW.tp1 := OLD.tp1;
      NEW.tp2 := OLD.tp2;
      NEW.tp3 := OLD.tp3;
      NEW.scan_audit := OLD.scan_audit;
      NEW.pending_tp := OLD.pending_tp;
      -- Preserve legitimate client-triggered pending fill promotion (`pending_tp -> tp`) while preventing target fabrication.
      IF NEW.tp IS DISTINCT FROM OLD.tp AND NOT (
        OLD.triggered_at IS NULL
        AND OLD.pending_tp IS NOT NULL
        AND NEW.tp IS NOT DISTINCT FROM OLD.pending_tp
      ) THEN
        NEW.tp := OLD.tp;
      END IF;
      NEW.settled_at := OLD.settled_at;
      NEW.closed_at := OLD.closed_at;
      NEW.settlement_verified := OLD.settlement_verified;
      NEW.verification_method := OLD.verification_method;
      NEW.settlement_proof_path := OLD.settlement_proof_path;
      NEW.settlement_note := OLD.settlement_note;
      NEW.unresolved := OLD.unresolved;
      NEW.unresolved_at := OLD.unresolved_at;
      NEW.result_r := OLD.result_r;
      NEW.result_currency := OLD.result_currency;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_guard_trade_outcome_fields ON public.trades;
CREATE TRIGGER trg_guard_trade_outcome_fields
  BEFORE INSERT OR UPDATE ON public.trades
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_trade_outcome_fields();

-- Replace the 5-argument signature cleanly so callers never hit overloaded-function ambiguity.
DROP FUNCTION IF EXISTS public.report_trade_outcome(uuid, uuid, text, text, text);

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

-- Keep administrator outcome overrides/resets consistent with structured WIN target metadata.
CREATE OR REPLACE FUNCTION public.set_trade_status(_trade_id uuid, _status text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _owner uuid;
  _is_final boolean := _status IN ('WIN', 'LOSS', 'BE', 'VOID');
  _now timestamptz := now();
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF _status NOT IN ('PENDING', 'WIN', 'LOSS', 'BE', 'VOID', 'OPEN') THEN RAISE EXCEPTION 'invalid_status'; END IF;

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
        outcome_reported_by = CASE WHEN _is_final THEN auth.uid() ELSE NULL END,
        settled_at = CASE WHEN _is_final THEN COALESCE(settled_at, _now) ELSE NULL END,
        closed_at = CASE WHEN _is_final THEN COALESCE(closed_at, _now) ELSE NULL END,
        settlement_verified = CASE WHEN _is_final THEN true ELSE false END,
        verification_method = CASE WHEN _is_final THEN 'admin_review' ELSE NULL END,
        settlement_note = CASE
          WHEN _is_final THEN COALESCE(settlement_note, 'Verified by admin review')
          ELSE settlement_note
        END,
        unresolved = false
    WHERE id = _trade_id
    RETURNING user_id INTO _owner;

  IF _owner IS NOT NULL THEN PERFORM public.recompute_creator_stats(_owner); END IF;
END;
$function$;
