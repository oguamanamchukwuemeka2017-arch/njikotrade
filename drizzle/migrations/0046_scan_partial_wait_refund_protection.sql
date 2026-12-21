-- INT-05A: Atomic Scan Billing, Source-Aware Partial WAIT Refunds & Charge-Level Idempotency
-- Candidate migration only: NOT applied to production without explicit owner approval.

ALTER TABLE public.scan_credit_charges
  ADD COLUMN IF NOT EXISTS partial_refund_status text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS partial_refund_requested_credits integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS partial_refund_wallet_credits integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS partial_refund_purchased_credits integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS partial_refund_referral_credits integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS partial_refund_subscription_credits integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS partial_refund_non_restorable_credits integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS partial_refund_reason text,
  ADD COLUMN IF NOT EXISTS partial_refund_tx_id uuid REFERENCES public.credit_transactions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS partial_refunded_at timestamptz;

ALTER TABLE public.scan_credit_charges
  DROP CONSTRAINT IF EXISTS scan_credit_charges_partial_refund_status_check,
  ADD CONSTRAINT scan_credit_charges_partial_refund_status_check
    CHECK (partial_refund_status IN (
      'none',
      'refunded',
      'partial_wallet_only_sub_expired',
      'partial_sub_capped',
      'sub_expired_not_restored'
    )),
  DROP CONSTRAINT IF EXISTS scan_credit_charges_partial_refund_requested_credits_check,
  ADD CONSTRAINT scan_credit_charges_partial_refund_requested_credits_check
    CHECK (partial_refund_requested_credits >= 0),
  DROP CONSTRAINT IF EXISTS scan_credit_charges_partial_refund_wallet_credits_check,
  ADD CONSTRAINT scan_credit_charges_partial_refund_wallet_credits_check
    CHECK (partial_refund_wallet_credits >= 0),
  DROP CONSTRAINT IF EXISTS scan_credit_charges_partial_refund_purchased_credits_check,
  ADD CONSTRAINT scan_credit_charges_partial_refund_purchased_credits_check
    CHECK (partial_refund_purchased_credits >= 0),
  DROP CONSTRAINT IF EXISTS scan_credit_charges_partial_refund_referral_credits_check,
  ADD CONSTRAINT scan_credit_charges_partial_refund_referral_credits_check
    CHECK (partial_refund_referral_credits >= 0),
  DROP CONSTRAINT IF EXISTS scan_credit_charges_partial_refund_subscription_credits_check,
  ADD CONSTRAINT scan_credit_charges_partial_refund_subscription_credits_check
    CHECK (partial_refund_subscription_credits >= 0),
  DROP CONSTRAINT IF EXISTS scan_credit_charges_partial_refund_non_restorable_credits_check,
  ADD CONSTRAINT scan_credit_charges_partial_refund_non_restorable_credits_check
    CHECK (partial_refund_non_restorable_credits >= 0);

CREATE UNIQUE INDEX IF NOT EXISTS scan_credit_charges_partial_refund_tx_uidx
  ON public.scan_credit_charges (partial_refund_tx_id)
  WHERE partial_refund_tx_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS credit_transactions_scan_partial_refund_job_uidx
  ON public.credit_transactions (scan_job_id)
  WHERE scan_job_id IS NOT NULL AND type = 'refund' AND description LIKE 'Scan partial refund%';

-- Source-aware, charge-idempotent partial refund settlement for COMPLETED scans only.
-- Restores sources in exact reverse consumption order:
--   1. purchased wallet credits (consumed last)
--   2. non-purchased wallet / referral credits (consumed second)
--   3. active subscription credits (consumed first, subject to period/refill snapshot & daily cap)
-- Never converts expired or rolled-over subscription credits into permanent wallet balance.
CREATE OR REPLACE FUNCTION public.apply_completed_scan_partial_refund(
  _charge_id uuid,
  _user_id uuid,
  _retained_cost integer,
  _reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _pre_job_id uuid;
  _charge public.scan_credit_charges%ROWTYPE;
  _prof public.profiles%ROWTYPE;
  _current_sub_tx_id uuid;
  _effective_retained integer := 0;
  _requested_refund integer := 0;
  _purchased_to_restore integer := 0;
  _rem_after_purchased integer := 0;
  _non_purch_deducted integer := 0;
  _non_purch_to_restore integer := 0;
  _wallet_to_restore integer := 0;
  _referral_to_restore integer := 0;
  _sub_requested integer := 0;
  _sub_eligible boolean := false;
  _sub_boundary_blocked boolean := false;
  _sub_capped boolean := false;
  _sub_to_restore integer := 0;
  _total_restored integer := 0;
  _non_restorable integer := 0;
  _actual_charged integer := 0;
  _partial_status text := 'none';
  _src_type text := 'free';
  _refund_tx_id uuid := NULL;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'missing_user';
  END IF;
  IF _charge_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'aborted', true, 'reason', 'missing_charge_id');
  END IF;

  SELECT sc.scan_job_id INTO _pre_job_id
  FROM public.scan_credit_charges sc
  WHERE sc.id = _charge_id AND sc.user_id = _user_id;

  IF _pre_job_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('scan_job:' || _pre_job_id::text));
  ELSE
    PERFORM pg_advisory_xact_lock(hashtext('direct_charge:' || _charge_id::text));
  END IF;

  SELECT * INTO _charge
  FROM public.scan_credit_charges
  WHERE id = _charge_id AND user_id = _user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'aborted', true, 'reason', 'charge_not_found');
  END IF;

  IF _charge.debit_status = 'refunded' THEN
    RETURN jsonb_build_object('ok', false, 'aborted', true, 'reason', 'charge_already_refunded');
  END IF;

  IF _charge.debit_status <> 'completed' OR _charge.trade_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'aborted', true, 'reason', 'scan_not_completed');
  END IF;

  IF _charge.partial_refund_status <> 'none' THEN
    _total_restored :=
      COALESCE(_charge.partial_refund_wallet_credits, 0) +
      COALESCE(_charge.partial_refund_subscription_credits, 0);
    _actual_charged := GREATEST(COALESCE(_charge.cost_credits, 0) - _total_restored, 0);
    RETURN jsonb_build_object(
      'ok', true,
      'aborted', false,
      'already_refunded', true,
      'partial_refund_settled', true,
      'trade_id', _charge.trade_id,
      'charged_credits', _actual_charged,
      'refunded_credits', _total_restored,
      'refund_requested_credits', COALESCE(_charge.partial_refund_requested_credits, 0),
      'refund_non_restorable_credits', COALESCE(_charge.partial_refund_non_restorable_credits, 0),
      'partial_refund_status', _charge.partial_refund_status,
      'wallet_refunded', COALESCE(_charge.partial_refund_wallet_credits, 0),
      'purchased_refunded', COALESCE(_charge.partial_refund_purchased_credits, 0),
      'referral_refunded', COALESCE(_charge.partial_refund_referral_credits, 0),
      'subscription_refunded', COALESCE(_charge.partial_refund_subscription_credits, 0),
      'partial_refund_tx_id', _charge.partial_refund_tx_id
    );
  END IF;

  IF _charge.free_scan_consumed THEN
    RETURN jsonb_build_object(
      'ok', true,
      'aborted', false,
      'already_refunded', false,
      'partial_refund_settled', true,
      'trade_id', _charge.trade_id,
      'charged_credits', 0,
      'refunded_credits', 0,
      'refund_requested_credits', 0,
      'refund_non_restorable_credits', 0,
      'partial_refund_status', 'none',
      'wallet_refunded', 0,
      'purchased_refunded', 0,
      'referral_refunded', 0,
      'subscription_refunded', 0,
      'partial_refund_tx_id', NULL
    );
  END IF;

  _effective_retained := LEAST(GREATEST(COALESCE(_retained_cost, _charge.cost_credits), 0), COALESCE(_charge.cost_credits, 0));
  _requested_refund := GREATEST(COALESCE(_charge.cost_credits, 0) - _effective_retained, 0);

  IF _requested_refund <= 0 THEN
    RETURN jsonb_build_object(
      'ok', true,
      'aborted', false,
      'already_refunded', false,
      'partial_refund_settled', true,
      'trade_id', _charge.trade_id,
      'charged_credits', COALESCE(_charge.cost_credits, 0),
      'refunded_credits', 0,
      'refund_requested_credits', 0,
      'refund_non_restorable_credits', 0,
      'partial_refund_status', 'none',
      'wallet_refunded', 0,
      'purchased_refunded', 0,
      'referral_refunded', 0,
      'subscription_refunded', 0,
      'partial_refund_tx_id', NULL
    );
  END IF;

  -- Sync subscription expiry/refill BEFORE locking profile so midnight/expiry boundaries are exact.
  IF COALESCE(_charge.subscription_credits_deducted, 0) > 0 THEN
    PERFORM public.sync_subscription_refill(_user_id);
  END IF;

  SELECT * INTO _prof
  FROM public.profiles
  WHERE id = _user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'user_not_found';
  END IF;

  -- Reverse consumption order:
  -- 1) Purchased wallet credits (last consumed)
  _purchased_to_restore := LEAST(_requested_refund, COALESCE(_charge.purchased_credits_deducted, 0));
  _rem_after_purchased := _requested_refund - _purchased_to_restore;

  -- 2) Non-purchased wallet credits (referral + promo/free wallet)
  _non_purch_deducted := GREATEST(
    COALESCE(_charge.wallet_credits_deducted, 0) - COALESCE(_charge.purchased_credits_deducted, 0),
    0
  );
  _non_purch_to_restore := LEAST(_rem_after_purchased, _non_purch_deducted);
  _wallet_to_restore := _purchased_to_restore + _non_purch_to_restore;
  _referral_to_restore := LEAST(COALESCE(_charge.referral_credits_deducted, 0), _non_purch_to_restore);

  -- 3) Subscription credits (first consumed) — strictly bounded to same active period, refill cycle & daily cap.
  _sub_requested := LEAST(_rem_after_purchased - _non_purch_to_restore, COALESCE(_charge.subscription_credits_deducted, 0));

  IF _sub_requested > 0 THEN
    SELECT ct.id INTO _current_sub_tx_id
    FROM public.credit_transactions ct
    WHERE ct.user_id = _user_id AND ct.type = 'subscription'
    ORDER BY ct.created_at DESC, ct.id DESC
    LIMIT 1;

    _sub_eligible := (
      _prof.subscription_expires_at IS NOT NULL
      AND _prof.subscription_expires_at > now()
      AND _prof.subscription_plan IS NOT NULL
      AND _charge.subscription_plan_snapshot IS NOT NULL
      AND _prof.subscription_plan = _charge.subscription_plan_snapshot
      AND COALESCE(_prof.subscription_daily_credits, 0) = COALESCE(_charge.subscription_daily_credits_snapshot, 0)
      AND _charge.subscription_expires_at_snapshot IS NOT NULL
      AND _prof.subscription_expires_at = _charge.subscription_expires_at_snapshot
      AND _charge.subscription_refill_on_snapshot IS NOT NULL
      AND _prof.subscription_last_refill_on IS NOT NULL
      AND _prof.subscription_last_refill_on = _charge.subscription_refill_on_snapshot
      AND _charge.subscription_next_refill_at_snapshot IS NOT NULL
      AND _prof.subscription_next_refill_at IS NOT NULL
      AND _prof.subscription_next_refill_at = _charge.subscription_next_refill_at_snapshot
      AND (
        (_charge.subscription_tx_id_snapshot IS NULL AND _current_sub_tx_id IS NULL)
        OR _current_sub_tx_id = _charge.subscription_tx_id_snapshot
      )
    );

    IF _sub_eligible THEN
      _sub_to_restore := LEAST(
        _sub_requested,
        GREATEST(COALESCE(_prof.subscription_daily_credits, 0) - COALESCE(_prof.subscription_credits, 0), 0)
      );
      _sub_capped := (_sub_to_restore < _sub_requested);
    ELSE
      _sub_to_restore := 0;
      _sub_boundary_blocked := true;
    END IF;
  END IF;

  _total_restored := _wallet_to_restore + _sub_to_restore;
  _non_restorable := GREATEST(_requested_refund - _total_restored, 0);
  _actual_charged := GREATEST(COALESCE(_charge.cost_credits, 0) - _total_restored, 0);

  _partial_status := CASE
    WHEN _non_restorable = 0 THEN 'refunded'
    WHEN _total_restored = 0 AND _sub_boundary_blocked THEN 'sub_expired_not_restored'
    WHEN _total_restored = 0 THEN 'partial_sub_capped'
    WHEN _sub_boundary_blocked THEN 'partial_wallet_only_sub_expired'
    ELSE 'partial_sub_capped'
  END;

  IF _wallet_to_restore > 0 THEN
    UPDATE public.profiles
    SET credits = credits + _wallet_to_restore,
        purchased_credits = LEAST(
          COALESCE(purchased_credits, 0) + _purchased_to_restore,
          credits + _wallet_to_restore
        ),
        referral_credits = LEAST(
          COALESCE(referral_credits, 0) + _referral_to_restore,
          credits + _wallet_to_restore
        )
    WHERE id = _user_id;
  END IF;

  IF _sub_to_restore > 0 THEN
    UPDATE public.profiles
    SET subscription_credits = subscription_credits + _sub_to_restore
    WHERE id = _user_id;
  END IF;

  IF _total_restored > 0 THEN
    _src_type := CASE
      WHEN _sub_to_restore > 0 AND _wallet_to_restore > 0 THEN 'mixed'
      WHEN _sub_to_restore > 0 THEN 'subscription'
      WHEN _purchased_to_restore > 0 AND _purchased_to_restore >= _wallet_to_restore THEN 'purchased'
      WHEN _purchased_to_restore > 0 THEN 'mixed'
      ELSE 'free'
    END;

    INSERT INTO public.credit_transactions (user_id, scan_job_id, type, amount, credit_source_type, description)
    VALUES (
      _user_id,
      _charge.scan_job_id,
      'refund',
      _total_restored,
      _src_type,
      CASE
        WHEN _partial_status = 'partial_wallet_only_sub_expired'
          THEN 'Scan partial refund (' || _total_restored::text || ' CR wallet restored; ' || _non_restorable::text || ' CR subscription expired/rolled over) · ' || left(COALESCE(_reason, 'WAIT review fee'), 65)
        WHEN _partial_status = 'partial_sub_capped'
          THEN 'Scan partial refund (' || _total_restored::text || ' CR restored; ' || _non_restorable::text || ' CR capped by daily allowance) · ' || left(COALESCE(_reason, 'WAIT review fee'), 65)
        ELSE 'Scan partial refund (' || _total_restored::text || ' CR restored; ' || _actual_charged::text || ' CR kept) · ' || left(COALESCE(_reason, 'WAIT review fee'), 75)
      END
    )
    RETURNING id INTO _refund_tx_id;
  END IF;

  UPDATE public.scan_credit_charges
  SET partial_refund_status = _partial_status,
      partial_refund_requested_credits = _requested_refund,
      partial_refund_wallet_credits = _wallet_to_restore,
      partial_refund_purchased_credits = _purchased_to_restore,
      partial_refund_referral_credits = _referral_to_restore,
      partial_refund_subscription_credits = _sub_to_restore,
      partial_refund_non_restorable_credits = _non_restorable,
      partial_refund_reason = left(COALESCE(_reason, 'WAIT review fee'), 200),
      partial_refund_tx_id = _refund_tx_id,
      partial_refunded_at = now()
  WHERE id = _charge.id;

  RETURN jsonb_build_object(
    'ok', true,
    'aborted', false,
    'already_refunded', false,
    'partial_refund_settled', true,
    'trade_id', _charge.trade_id,
    'charged_credits', _actual_charged,
    'refunded_credits', _total_restored,
    'refund_requested_credits', _requested_refund,
    'refund_non_restorable_credits', _non_restorable,
    'partial_refund_status', _partial_status,
    'wallet_refunded', _wallet_to_restore,
    'purchased_refunded', _purchased_to_restore,
    'referral_refunded', _referral_to_restore,
    'subscription_refunded', _sub_to_restore,
    'partial_refund_tx_id', _refund_tx_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.apply_completed_scan_partial_refund(uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_completed_scan_partial_refund(uuid, uuid, integer, text) TO service_role;

-- Replace 6-arg persist_completed_scan_trade with an atomic 8-arg version (with NULL defaults
-- for backward compatibility) that persists the completed trade and settles any eligible
-- partial WAIT refund inside the exact same transaction, updating scan_jobs.result with
-- authoritative settled credit figures.
DROP FUNCTION IF EXISTS public.persist_completed_scan_trade(uuid, uuid, uuid, uuid, jsonb, jsonb);

CREATE OR REPLACE FUNCTION public.persist_completed_scan_trade(
  _job_id uuid,
  _charge_id uuid,
  _user_id uuid,
  _execution_token uuid,
  _trade jsonb,
  _job_result jsonb DEFAULT NULL,
  _partial_refund_target_retained integer DEFAULT NULL,
  _partial_refund_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _job public.scan_jobs%ROWTYPE;
  _charge public.scan_credit_charges%ROWTYPE;
  _trade_id uuid;
  _partial_res jsonb := NULL;
  _final_job_result jsonb := _job_result;
  _settled_charged integer;
  _settled_refunded integer;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'missing_user';
  END IF;

  IF _job_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('scan_job:' || _job_id::text));

    SELECT * INTO _job
    FROM public.scan_jobs
    WHERE id = _job_id AND user_id = _user_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'job_not_found';
    END IF;

    IF _job.status = 'error' THEN
      RETURN jsonb_build_object('ok', false, 'aborted', true, 'reason', 'job_already_error_or_refunded');
    END IF;

    IF _execution_token IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'aborted', true, 'reason', 'missing_execution_token');
    END IF;

    IF _job.execution_token IS NULL OR _job.execution_token <> _execution_token THEN
      RETURN jsonb_build_object('ok', false, 'aborted', true, 'reason', 'stale_execution_token');
    END IF;

    IF _job.status = 'done' AND _job.trade_id IS NOT NULL THEN
      SELECT * INTO _charge
      FROM public.scan_credit_charges
      WHERE scan_job_id = _job_id AND user_id = _user_id;

      _settled_refunded :=
        COALESCE(_charge.partial_refund_wallet_credits, 0) +
        COALESCE(_charge.partial_refund_subscription_credits, 0);
      _settled_charged := GREATEST(COALESCE(_charge.cost_credits, 0) - _settled_refunded, 0);

      RETURN jsonb_build_object(
        'ok', true,
        'already_completed', true,
        'aborted', false,
        'trade_id', _job.trade_id,
        'partial_refund_settled', true,
        'charged_credits', _settled_charged,
        'refunded_credits', _settled_refunded,
        'refund_requested_credits', COALESCE(_charge.partial_refund_requested_credits, 0),
        'refund_non_restorable_credits', COALESCE(_charge.partial_refund_non_restorable_credits, 0),
        'partial_refund_status', COALESCE(_charge.partial_refund_status, 'none'),
        'wallet_refunded', COALESCE(_charge.partial_refund_wallet_credits, 0),
        'subscription_refunded', COALESCE(_charge.partial_refund_subscription_credits, 0)
      );
    END IF;

    IF _job.status <> 'running' THEN
      RETURN jsonb_build_object('ok', false, 'aborted', true, 'reason', 'job_not_running');
    END IF;

    IF _charge_id IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'aborted', true, 'reason', 'missing_charge_id');
    END IF;

    SELECT * INTO _charge
    FROM public.scan_credit_charges
    WHERE id = _charge_id
      AND scan_job_id = _job_id
      AND user_id = _user_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'aborted', true, 'reason', 'charge_job_mismatch_or_missing');
    END IF;
  ELSE
    -- Direct analysis path without job ID must still prove an authorized direct charge.
    IF _charge_id IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'aborted', true, 'reason', 'missing_authorized_charge');
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('direct_charge:' || _charge_id::text));

    SELECT * INTO _charge
    FROM public.scan_credit_charges
    WHERE id = _charge_id
      AND user_id = _user_id
      AND scan_job_id IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'aborted', true, 'reason', 'charge_not_found');
    END IF;
  END IF;

  IF _charge.debit_status = 'completed' AND _charge.trade_id IS NOT NULL THEN
    _settled_refunded :=
      COALESCE(_charge.partial_refund_wallet_credits, 0) +
      COALESCE(_charge.partial_refund_subscription_credits, 0);
    _settled_charged := GREATEST(COALESCE(_charge.cost_credits, 0) - _settled_refunded, 0);

    IF _job_id IS NOT NULL AND _job.status <> 'done' THEN
      UPDATE public.scan_jobs
      SET status = 'done',
          trade_id = _charge.trade_id,
          result = COALESCE(_job_result, result),
          error_code = NULL,
          finished_at = COALESCE(finished_at, now())
      WHERE id = _job_id AND user_id = _user_id;
    END IF;
    RETURN jsonb_build_object(
      'ok', true,
      'already_completed', true,
      'aborted', false,
      'trade_id', _charge.trade_id,
      'partial_refund_settled', true,
      'charged_credits', _settled_charged,
      'refunded_credits', _settled_refunded,
      'refund_requested_credits', COALESCE(_charge.partial_refund_requested_credits, 0),
      'refund_non_restorable_credits', COALESCE(_charge.partial_refund_non_restorable_credits, 0),
      'partial_refund_status', COALESCE(_charge.partial_refund_status, 'none'),
      'wallet_refunded', COALESCE(_charge.partial_refund_wallet_credits, 0),
      'subscription_refunded', COALESCE(_charge.partial_refund_subscription_credits, 0)
    );
  END IF;

  IF _charge.debit_status = 'refunded' THEN
    RETURN jsonb_build_object('ok', false, 'aborted', true, 'reason', 'charge_already_refunded');
  END IF;

  IF _charge.debit_status <> 'debited' THEN
    RETURN jsonb_build_object('ok', false, 'aborted', true, 'reason', 'charge_not_authorized');
  END IF;

  INSERT INTO public.trades (
    user_id,
    market,
    pair,
    timeframe,
    trade_type,
    status,
    shared,
    scan_mode,
    scanned_at,
    scan_duration_ms,
    scan_audit,
    entry,
    sl,
    tp,
    tp1,
    tp2,
    tp3,
    pending_order_type,
    pending_entry,
    pending_sl,
    pending_tp,
    pending_lot_size,
    direction,
    score,
    gates,
    gates_passed,
    invalidation_triggered,
    invalidation_reason,
    confidence_pct,
    trade_bias,
    risk_reward_ratio,
    risk_assessment,
    prop_firm_notes,
    overall_rationale,
    flags,
    image_url,
    position_key,
    open_position,
    detected_position,
    management_action,
    management_new_sl,
    management_reasoning,
    management_invalidation,
    management_next_check
  )
  VALUES (
    _user_id,
    COALESCE(_trade->>'market', 'Forex'),
    COALESCE(_trade->>'pair', 'UNKNOWN'),
    COALESCE(_trade->>'timeframe', 'H1'),
    COALESCE(_trade->>'trade_type', 'Scalp'),
    COALESCE(_trade->>'status', 'graded'),
    COALESCE((_trade->>'shared')::boolean, false),
    COALESCE(_trade->>'scan_mode', 'entry'),
    NULLIF(_trade->>'scanned_at', '')::timestamptz,
    NULLIF(_trade->>'scan_duration_ms', '')::integer,
    _trade->'scan_audit',
    NULLIF(_trade->>'entry', '')::numeric,
    NULLIF(_trade->>'sl', '')::numeric,
    NULLIF(_trade->>'tp', '')::numeric,
    NULLIF(_trade->>'tp1', '')::numeric,
    NULLIF(_trade->>'tp2', '')::numeric,
    NULLIF(_trade->>'tp3', '')::numeric,
    NULLIF(_trade->>'pending_order_type', ''),
    NULLIF(_trade->>'pending_entry', '')::numeric,
    NULLIF(_trade->>'pending_sl', '')::numeric,
    NULLIF(_trade->>'pending_tp', '')::numeric,
    NULLIF(_trade->>'pending_lot_size', '')::numeric,
    COALESCE(_trade->>'direction', 'long'),
    NULLIF(_trade->>'score', '')::integer,
    _trade->'gates',
    NULLIF(_trade->>'gates_passed', '')::integer,
    COALESCE((_trade->>'invalidation_triggered')::boolean, false),
    NULLIF(_trade->>'invalidation_reason', ''),
    NULLIF(_trade->>'confidence_pct', '')::integer,
    NULLIF(_trade->>'trade_bias', ''),
    NULLIF(_trade->>'risk_reward_ratio', '')::numeric,
    NULLIF(_trade->>'risk_assessment', ''),
    NULLIF(_trade->>'prop_firm_notes', ''),
    NULLIF(_trade->>'overall_rationale', ''),
    _trade->'flags',
    NULLIF(_trade->>'image_url', ''),
    NULLIF(_trade->>'position_key', ''),
    _trade->'open_position',
    _trade->'detected_position',
    NULLIF(_trade->>'management_action', ''),
    NULLIF(_trade->>'management_new_sl', '')::numeric,
    NULLIF(_trade->>'management_reasoning', ''),
    NULLIF(_trade->>'management_invalidation', ''),
    NULLIF(_trade->>'management_next_check', '')
  )
  RETURNING id INTO _trade_id;

  UPDATE public.scan_credit_charges
  SET debit_status = 'completed',
      refund_status = 'not_eligible_completed',
      trade_id = _trade_id,
      completed_at = COALESCE(completed_at, now())
  WHERE id = _charge.id;

  IF _partial_refund_target_retained IS NOT NULL AND NOT _charge.free_scan_consumed THEN
    _partial_res := public.apply_completed_scan_partial_refund(
      _charge.id,
      _user_id,
      _partial_refund_target_retained,
      _partial_refund_reason
    );

    _settled_charged := COALESCE((_partial_res->>'charged_credits')::integer, COALESCE(_charge.cost_credits, 0));
    _settled_refunded := COALESCE((_partial_res->>'refunded_credits')::integer, 0);

    IF _final_job_result IS NOT NULL THEN
      _final_job_result := _final_job_result || jsonb_build_object(
        'charged_credits', _settled_charged,
        'refunded_credits', _settled_refunded,
        'refund_requested_credits', COALESCE((_partial_res->>'refund_requested_credits')::integer, 0),
        'refund_non_restorable_credits', COALESCE((_partial_res->>'refund_non_restorable_credits')::integer, 0),
        'partial_refund_status', COALESCE(_partial_res->>'partial_refund_status', 'none'),
        'partial_refund_wallet_credits', COALESCE((_partial_res->>'wallet_refunded')::integer, 0),
        'partial_refund_subscription_credits', COALESCE((_partial_res->>'subscription_refunded')::integer, 0)
      );
    END IF;
  ELSE
    _settled_charged := CASE WHEN _charge.free_scan_consumed THEN 0 ELSE COALESCE(_charge.cost_credits, 0) END;
    _settled_refunded := 0;
  END IF;

  IF _job_id IS NOT NULL THEN
    UPDATE public.scan_jobs
    SET status = 'done',
        trade_id = _trade_id,
        result = COALESCE(_final_job_result, result),
        error_code = NULL,
        finished_at = COALESCE(finished_at, now())
    WHERE id = _job_id AND user_id = _user_id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'already_completed', false,
    'aborted', false,
    'trade_id', _trade_id,
    'partial_refund_settled', true,
    'charged_credits', _settled_charged,
    'refunded_credits', _settled_refunded,
    'refund_requested_credits', COALESCE((_partial_res->>'refund_requested_credits')::integer, 0),
    'refund_non_restorable_credits', COALESCE((_partial_res->>'refund_non_restorable_credits')::integer, 0),
    'partial_refund_status', COALESCE(_partial_res->>'partial_refund_status', 'none'),
    'wallet_refunded', COALESCE((_partial_res->>'wallet_refunded')::integer, 0),
    'purchased_refunded', COALESCE((_partial_res->>'purchased_refunded')::integer, 0),
    'referral_refunded', COALESCE((_partial_res->>'referral_refunded')::integer, 0),
    'subscription_refunded', COALESCE((_partial_res->>'subscription_refunded')::integer, 0)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.persist_completed_scan_trade(uuid, uuid, uuid, uuid, jsonb, jsonb, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.persist_completed_scan_trade(uuid, uuid, uuid, uuid, jsonb, jsonb, integer, text) TO service_role;

-- Harden legacy `refund_scan_credits` so partial refunds require a bound completed
-- `scan_credit_charges` row, obey reverse-consumption source restoration and
-- subscription boundaries, and cannot bypass persistence or duplicate credits.
DROP FUNCTION IF EXISTS public.refund_scan_credits(uuid, integer, text);

CREATE OR REPLACE FUNCTION public.refund_scan_credits(
  _user_id uuid,
  _amount integer,
  _description text,
  _charge_id uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _charge public.scan_credit_charges%ROWTYPE;
  _retained integer;
  _res jsonb;
  _bal integer;
BEGIN
  IF _user_id IS NULL THEN RAISE EXCEPTION 'missing_user'; END IF;
  IF _amount IS NULL OR _amount <= 0 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  IF _charge_id IS NULL THEN RAISE EXCEPTION 'missing_charge_id'; END IF;

  SELECT * INTO _charge
  FROM public.scan_credit_charges
  WHERE id = _charge_id AND user_id = _user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'charge_not_found';
  END IF;

  IF _charge.debit_status = 'refunded' THEN
    RAISE EXCEPTION 'charge_already_refunded';
  END IF;

  IF _charge.debit_status <> 'completed' OR _charge.trade_id IS NULL THEN
    RAISE EXCEPTION 'scan_not_completed';
  END IF;

  _retained := GREATEST(COALESCE(_charge.cost_credits, 0) - _amount, 0);
  _res := public.apply_completed_scan_partial_refund(_charge_id, _user_id, _retained, _description);

  IF COALESCE((_res->>'aborted')::boolean, false) THEN
    RAISE EXCEPTION '%', COALESCE(_res->>'reason', 'partial_refund_aborted');
  END IF;

  SELECT credits INTO _bal FROM public.profiles WHERE id = _user_id;
  RETURN COALESCE(_bal, 0);
END;
$function$;

REVOKE ALL ON FUNCTION public.refund_scan_credits(uuid, integer, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refund_scan_credits(uuid, integer, text, uuid) TO service_role;
