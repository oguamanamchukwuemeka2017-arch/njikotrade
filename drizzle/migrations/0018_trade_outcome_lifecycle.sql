-- Phase 7B Stage 1: Community Trade Accountability — Outcome Lifecycle & Security Foundation
-- Preserves all existing historical verified records and does NOT recalculate production statistics.

ALTER TABLE public.trades
  ADD COLUMN IF NOT EXISTS execution_state text,
  ADD COLUMN IF NOT EXISTS execution_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS user_outcome text,
  ADD COLUMN IF NOT EXISTS outcome_provenance text,
  ADD COLUMN IF NOT EXISTS outcome_reported_at timestamptz,
  ADD COLUMN IF NOT EXISTS outcome_reported_by uuid REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.trades
  DROP CONSTRAINT IF EXISTS trades_verification_method_check;

ALTER TABLE public.trades
  ADD CONSTRAINT trades_verification_method_check
  CHECK (
    verification_method IS NULL
    OR verification_method = ANY (ARRAY['screenshot'::text, 'admin_review'::text, 'self_reported'::text, 'user_reported'::text])
  );

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.trades'::regclass
      AND conname = 'trades_execution_state_check'
  ) THEN
    ALTER TABLE public.trades
      ADD CONSTRAINT trades_execution_state_check
      CHECK (execution_state IS NULL OR execution_state = ANY (ARRAY['OPEN'::text, 'IN_TRADE'::text]));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.trades'::regclass
      AND conname = 'trades_user_outcome_check'
  ) THEN
    ALTER TABLE public.trades
      ADD CONSTRAINT trades_user_outcome_check
      CHECK (user_outcome IS NULL OR user_outcome = ANY (ARRAY['WIN'::text, 'LOSS'::text, 'BE'::text, 'VOID'::text]));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.trades'::regclass
      AND conname = 'trades_outcome_provenance_check'
  ) THEN
    ALTER TABLE public.trades
      ADD CONSTRAINT trades_outcome_provenance_check
      CHECK (
        outcome_provenance IS NULL
        OR outcome_provenance = ANY (ARRAY['user_reported'::text, 'screenshot_verified'::text, 'admin_reviewed'::text])
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS trades_outcome_provenance_idx
  ON public.trades (user_id, outcome_provenance)
  WHERE outcome_provenance IS NOT NULL;

CREATE INDEX IF NOT EXISTS trades_execution_state_open_idx
  ON public.trades (user_id, execution_state)
  WHERE settled_at IS NULL AND execution_state IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_trades_settlement_proof_path
  ON public.trades (settlement_proof_path)
  WHERE settlement_proof_path IS NOT NULL;

-- Proof path must belong cleanly to the exact user + trade and avoid traversal or reuse.
CREATE OR REPLACE FUNCTION public.is_valid_trade_proof_path(_user_id uuid, _trade_id uuid, _path text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $function$
  SELECT _path IS NOT NULL
    AND position('..' IN _path) = 0
    AND position('\' IN _path) = 0
    AND _path ~* ('^' || _user_id::text || '/proofs/' || _trade_id::text || '/[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(png|jpg|jpeg|webp)$');
$function$;

-- Legacy upload path format used by uploadChartImage (`<userId>/<filename>.<ext>`) for existing screenshot verification.
CREATE OR REPLACE FUNCTION public.is_valid_legacy_user_upload_path(_user_id uuid, _path text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public'
AS $function$
  SELECT _path IS NOT NULL
    AND position('..' IN _path) = 0
    AND position('\' IN _path) = 0
    AND _path ~* ('^' || _user_id::text || '/[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(png|jpg|jpeg|webp)$');
$function$;

-- Shared eligibility predicate for verified creator statistics:
-- Excludes user_reported, legacy self_reported, and any unverified outcomes, while preserving
-- historical screenshot-verified and admin-reviewed outcomes.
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
  SELECT _settled_at IS NOT NULL
    AND _status IN ('WIN', 'LOSS', 'BE')
    AND COALESCE(_settlement_verified, false) = true
    AND COALESCE(_outcome_provenance, '') <> 'user_reported'
    AND COALESCE(_verification_method, '') NOT IN ('self_reported', 'user_reported')
    AND (
      _outcome_provenance IN ('screenshot_verified', 'admin_reviewed')
      OR _verification_method IN ('screenshot', 'admin_review')
    );
$function$;

-- Prevent direct client REST writes from forging outcome, provenance, proof, or stat fields,
-- while preserving legitimate client/server-session writes (`shared`, `unlock_cost`, pending fill promotion).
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

-- Verified statistics strictly exclude user-reported, legacy self_reported, and unverified
-- outcomes across settled_trades, win_rate, win_streak, roi, and max_drawdown.
CREATE OR REPLACE FUNCTION public.recompute_creator_stats(_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _settled int;
  _wins int;
  _streak int := 0;
  _rec record;
  _risk numeric;
  _r numeric;
  _equity numeric := 0;
  _peak numeric := 0;
  _dd numeric := 0;
  _maxdd numeric := 0;
BEGIN
  SELECT
    count(*) FILTER (
      WHERE public.is_trade_verified_for_stats(status, settled_at, settlement_verified, outcome_provenance, verification_method)
    ),
    count(*) FILTER (
      WHERE status = 'WIN'
        AND public.is_trade_verified_for_stats(status, settled_at, settlement_verified, outcome_provenance, verification_method)
    )
  INTO _settled, _wins
  FROM public.trades
  WHERE user_id = _user_id;

  FOR _rec IN
    SELECT status
    FROM public.trades
    WHERE user_id = _user_id
      AND status IN ('WIN', 'LOSS')
      AND public.is_trade_verified_for_stats(status, settled_at, settlement_verified, outcome_provenance, verification_method)
    ORDER BY settled_at DESC
  LOOP
    IF _rec.status = 'WIN' THEN
      _streak := _streak + 1;
    ELSE
      EXIT;
    END IF;
  END LOOP;

  SELECT COALESCE(risk_per_trade_pct, 1) INTO _risk FROM public.profiles WHERE id = _user_id;
  IF _risk IS NULL OR _risk <= 0 THEN _risk := 1; END IF;

  -- Equity curve in % of account, one point per verified settled trade (chronological).
  FOR _rec IN
    SELECT status, risk_reward_ratio
    FROM public.trades
    WHERE user_id = _user_id
      AND public.is_trade_verified_for_stats(status, settled_at, settlement_verified, outcome_provenance, verification_method)
    ORDER BY settled_at ASC
  LOOP
    _r := CASE
            WHEN _rec.status = 'WIN' THEN GREATEST(COALESCE(_rec.risk_reward_ratio, 1.5), 0.1)
            WHEN _rec.status = 'LOSS' THEN -1
            ELSE 0
          END;
    _equity := _equity + (_r * _risk);
    IF _equity > _peak THEN _peak := _equity; END IF;
    _dd := (_peak - _equity) / NULLIF(100 + _peak, 0) * 100;
    IF _dd > _maxdd THEN _maxdd := _dd; END IF;
  END LOOP;

  UPDATE public.profiles
  SET settled_trades = COALESCE(_settled, 0),
      win_rate = CASE WHEN COALESCE(_settled, 0) > 0
                      THEN round((_wins::numeric * 100) / _settled, 1)
                      ELSE 0 END,
      win_streak = _streak,
      roi = round(_equity, 2),
      max_drawdown = round(_maxdd, 2)
  WHERE id = _user_id;
END;
$function$;

-- Controlled server-only RPC for per-trade user outcome lifecycle reporting.
CREATE OR REPLACE FUNCTION public.report_trade_outcome(
  _trade_id uuid,
  _user_id uuid,
  _action text,
  _proof_path text DEFAULT NULL::text,
  _note text DEFAULT NULL::text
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
  _clean_note text := NULLIF(left(btrim(COALESCE(_note, '')), 300), '');
  _clean_proof text := NULLIF(btrim(COALESCE(_proof_path, '')), '');
  _now timestamptz := now();
  _next_exec text;
BEGIN
  IF _user_id IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF _action NOT IN ('OPEN', 'IN_TRADE', 'WIN', 'LOSS', 'BE', 'VOID') THEN
    RAISE EXCEPTION 'invalid_outcome_action';
  END IF;

  SELECT user_id, settled_at, user_outcome, status, execution_state
  INTO _owner, _settled, _existing_user_outcome, _existing_status, _existing_exec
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
    IF _clean_proof IS NOT NULL THEN
      RAISE EXCEPTION 'proof_not_allowed_for_execution_state';
    END IF;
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
      'outcome_provenance', NULL,
      'outcome_reported_at', NULL,
      'settlement_verified', false
    );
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

  -- Only update unresolved counter; verified stats never include user_reported outcomes.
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
    'outcome_provenance', 'user_reported',
    'outcome_reported_at', _now,
    'settlement_verified', false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.report_trade_outcome(uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.report_trade_outcome(uuid, uuid, text, text, text) TO service_role;

-- Server-only replacement for client-callable settle_trade so _verified and proof reuse cannot be forged.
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
  _owner uuid;
  _settled timestamptz;
  _clean_proof text := NULLIF(btrim(COALESCE(_proof_path, '')), '');
  _provenance text := CASE WHEN COALESCE(_verified, false) THEN 'screenshot_verified' ELSE 'user_reported' END;
  _method text := CASE WHEN COALESCE(_verified, false) THEN 'screenshot' ELSE 'user_reported' END;
BEGIN
  IF _user_id IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF _result NOT IN ('WIN','LOSS','BE','VOID') THEN RAISE EXCEPTION 'invalid_result'; END IF;

  SELECT user_id, settled_at INTO _owner, _settled FROM public.trades WHERE id = _trade_id FOR UPDATE;
  IF _owner IS NULL THEN RAISE EXCEPTION 'trade_not_found'; END IF;
  IF _owner <> _user_id THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF _settled IS NOT NULL THEN RAISE EXCEPTION 'already_settled'; END IF;
  IF _result = 'WIN' AND NOT COALESCE(_verified, false) THEN RAISE EXCEPTION 'win_requires_verification'; END IF;

  IF _clean_proof IS NOT NULL THEN
    IF NOT (
      public.is_valid_trade_proof_path(_user_id, _trade_id, _clean_proof)
      OR public.is_valid_legacy_user_upload_path(_user_id, _clean_proof)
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

  BEGIN
    UPDATE public.trades
    SET status = _result,
        execution_state = CASE WHEN _result IN ('WIN','LOSS','BE') THEN 'IN_TRADE' ELSE COALESCE(execution_state, 'OPEN') END,
        execution_updated_at = now(),
        user_outcome = _result,
        outcome_provenance = _provenance,
        outcome_reported_at = now(),
        outcome_reported_by = _user_id,
        settled_at = now(),
        closed_at = COALESCE(closed_at, now()),
        settlement_verified = COALESCE(_verified, false),
        verification_method = _method,
        settlement_proof_path = _clean_proof,
        settlement_note = _note,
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

  IF COALESCE(_verified, false) THEN
    PERFORM public.recompute_creator_stats(_user_id);
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.settle_trade_verified(uuid, uuid, text, boolean, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_trade_verified(uuid, uuid, text, boolean, text, text) TO service_role;

-- Prevent direct browser calls to legacy settle_trade RPC (must go through verified server function).
REVOKE ALL ON FUNCTION public.settle_trade(uuid, text, boolean, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_trade(uuid, text, boolean, text, text) TO service_role;

-- Admin review continues to qualify under existing verified-statistics rules and keeps provenance explicit.
CREATE OR REPLACE FUNCTION public.set_trade_status(_trade_id uuid, _status text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _owner uuid;
  _is_final boolean := _status IN ('WIN','LOSS','BE','VOID');
  _now timestamptz := now();
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF _status NOT IN ('PENDING','WIN','LOSS','BE','VOID','OPEN') THEN RAISE EXCEPTION 'invalid_status'; END IF;

  UPDATE public.trades
    SET status = _status,
        execution_state = CASE
          WHEN _status IN ('OPEN', 'PENDING') THEN 'OPEN'
          WHEN _status IN ('WIN', 'LOSS', 'BE') THEN 'IN_TRADE'
          ELSE execution_state
        END,
        execution_updated_at = _now,
        user_outcome = CASE WHEN _is_final THEN _status ELSE NULL END,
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
