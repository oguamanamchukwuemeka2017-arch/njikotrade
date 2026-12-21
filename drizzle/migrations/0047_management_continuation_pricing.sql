-- INT-05B: Fair Trade Management Continuation (15 CR review fee -> 25 CR continuation = 40 CR combined)
--
-- Policy:
--   * Preserve standard MANAGEMENT_SCAN_FEE = 40 CR.
--   * When a paid non-Binary new_entry scan completes and actually retains only
--     the flat 15 CR review fee due to an existing_position_hold or
--     clarification_required advisory, mark that completed charge as eligible
--     for a single-use 25 CR Trade Management continuation within 30 minutes
--     for the same user, server-verified image SHA-256, instrument and timeframe.
--   * Continuation eligibility and pricing are resolved and bound atomically in
--     PostgreSQL under profiles row lock; free onboarding scans never unlock or
--     consume paid continuations, and failed 25 CR continuations release their
--     claim back to the parent charge ONLY while still inside the 30m window.
--   * Preserves all 0021 debit/refund protections and 0046 partial WAIT refund
--     settlement rules with full backwards compatibility for existing callers.

ALTER TABLE public.scan_credit_charges
  ADD COLUMN IF NOT EXISTS image_sha256 text,
  ADD COLUMN IF NOT EXISTS continuation_pair text,
  ADD COLUMN IF NOT EXISTS continuation_timeframe text,
  ADD COLUMN IF NOT EXISTS continuation_eligible boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS continuation_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS continuation_source_charge_id uuid REFERENCES public.scan_credit_charges(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS continuation_claimed_by_charge_id uuid REFERENCES public.scan_credit_charges(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS continuation_credit_applied integer NOT NULL DEFAULT 0;

-- At most one child charge can be referenced as a parent's claimed continuation.
CREATE UNIQUE INDEX IF NOT EXISTS scan_credit_charges_cont_claimed_uidx
  ON public.scan_credit_charges (continuation_claimed_by_charge_id)
  WHERE continuation_claimed_by_charge_id IS NOT NULL;

-- At most one non-refunded continuation child charge can point to the same parent charge.
-- If the child fails and is refunded before the 30-minute window expires, its claim is released
-- and a subsequent retry can insert a fresh active continuation child.
CREATE UNIQUE INDEX IF NOT EXISTS scan_credit_charges_cont_source_active_uidx
  ON public.scan_credit_charges (continuation_source_charge_id)
  WHERE continuation_source_charge_id IS NOT NULL
    AND debit_status <> 'refunded';

CREATE INDEX IF NOT EXISTS scan_credit_charges_cont_lookup_idx
  ON public.scan_credit_charges (user_id, continuation_pair, continuation_timeframe, image_sha256, continuation_expires_at DESC)
  WHERE continuation_eligible = true
    AND continuation_claimed_by_charge_id IS NULL;

-- Read-only eligibility check (callable only via service_role from authenticated server functions).
CREATE OR REPLACE FUNCTION public.check_management_continuation_eligibility(
  _user_id uuid,
  _pair text,
  _timeframe text,
  _image_sha256 text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _norm_pair text := NULLIF(upper(btrim(COALESCE(_pair, ''))), '');
  _norm_tf text := NULLIF(upper(btrim(COALESCE(_timeframe, ''))), '');
  _norm_sha text := NULLIF(lower(btrim(COALESCE(_image_sha256, ''))), '');
  _parent public.scan_credit_charges%ROWTYPE;
BEGIN
  IF _user_id IS NULL OR _norm_pair IS NULL OR _norm_tf IS NULL OR _norm_sha IS NULL THEN
    RETURN jsonb_build_object(
      'eligible', false,
      'fee', 40,
      'standard_fee', 40,
      'credit_applied', 0,
      'combined_total_fee', 40,
      'source_charge_id', NULL,
      'source_trade_id', NULL,
      'expires_at', NULL
    );
  END IF;

  SELECT * INTO _parent
  FROM public.scan_credit_charges
  WHERE user_id = _user_id
    AND continuation_eligible = true
    AND debit_status = 'completed'
    AND free_scan_consumed = false
    AND continuation_claimed_by_charge_id IS NULL
    AND continuation_expires_at IS NOT NULL
    AND continuation_expires_at > now()
    AND continuation_pair = _norm_pair
    AND continuation_timeframe = _norm_tf
    AND image_sha256 = _norm_sha
    AND GREATEST(
      COALESCE(cost_credits, 0) - (
        COALESCE(partial_refund_wallet_credits, 0) +
        COALESCE(partial_refund_subscription_credits, 0)
      ),
      0
    ) = 15
  ORDER BY completed_at DESC NULLS LAST, created_at DESC, id DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'eligible', false,
      'fee', 40,
      'standard_fee', 40,
      'credit_applied', 0,
      'combined_total_fee', 40,
      'source_charge_id', NULL,
      'source_trade_id', NULL,
      'expires_at', NULL
    );
  END IF;

  RETURN jsonb_build_object(
    'eligible', true,
    'fee', 25,
    'standard_fee', 40,
    'credit_applied', 15,
    'combined_total_fee', 40,
    'source_charge_id', _parent.id,
    'source_trade_id', _parent.trade_id,
    'expires_at', _parent.continuation_expires_at
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.check_management_continuation_eligibility(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_management_continuation_eligibility(uuid, text, text, text) TO service_role;

-- Update authorize_scan_job_debit with optional continuation context parameters while
-- preserving full compatibility with 5-arg and 6-arg callers.
DROP FUNCTION IF EXISTS public.authorize_scan_job_debit(uuid, uuid, integer, text, uuid, text);
DROP FUNCTION IF EXISTS public.authorize_scan_job_debit(uuid, uuid, integer, text, uuid, text, text, text, text, text);

CREATE OR REPLACE FUNCTION public.authorize_scan_job_debit(
  _job_id uuid,
  _user_id uuid,
  _cost integer,
  _description text DEFAULT NULL,
  _execution_token uuid DEFAULT NULL,
  _idempotency_key text DEFAULT NULL,
  _scan_mode text DEFAULT 'entry',
  _pair text DEFAULT NULL,
  _timeframe text DEFAULT NULL,
  _image_sha256 text DEFAULT NULL,
  _expected_cost integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _job public.scan_jobs%ROWTYPE;
  _charge public.scan_credit_charges%ROWTYPE;
  _prof public.profiles%ROWTYPE;
  _cont_parent public.scan_credit_charges%ROWTYPE;
  _direct_key text := NULLIF(trim(COALESCE(_idempotency_key, '')), '');
  _norm_mode text := COALESCE(NULLIF(lower(btrim(COALESCE(_scan_mode, 'entry'))), ''), 'entry');
  _norm_pair text := NULLIF(upper(btrim(COALESCE(_pair, ''))), '');
  _norm_tf text := NULLIF(upper(btrim(COALESCE(_timeframe, ''))), '');
  _norm_sha text := NULLIF(lower(btrim(COALESCE(_image_sha256, ''))), '');
  _effective_cost integer;
  _cont_credit integer := 0;
  _cont_source_id uuid := NULL;
  _cont_expires_at timestamptz := NULL;
  _effective_desc text;
  _rem integer;
  _used integer;
  _limit integer;
  _exp timestamptz;
  _sub_avail integer;
  _from_sub integer;
  _rest integer;
  _free_wallet integer;
  _purchased_deducted integer;
  _referral_deducted integer;
  _src_type text;
  _tx_id uuid;
  _charge_id uuid;
  _sub_tx_id uuid;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'missing_user';
  END IF;
  IF _cost IS NULL OR _cost <= 0 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  IF _expected_cost IS NOT NULL AND _expected_cost <= 0 THEN
    RAISE EXCEPTION 'invalid_amount';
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
      RETURN jsonb_build_object('ok', false, 'blocked', true, 'reason', 'job_already_terminal');
    END IF;

    IF _job.status = 'done' AND _job.trade_id IS NOT NULL THEN
      IF _execution_token IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'blocked', true, 'reason', 'missing_execution_token');
      END IF;
      IF _job.execution_token IS NULL OR _job.execution_token <> _execution_token THEN
        RETURN jsonb_build_object('ok', false, 'blocked', true, 'reason', 'stale_execution_token');
      END IF;
      RETURN jsonb_build_object(
        'ok', true,
        'already_completed', true,
        'trade_id', _job.trade_id
      );
    END IF;

    IF _job.status <> 'running' THEN
      RETURN jsonb_build_object('ok', false, 'blocked', true, 'reason', 'job_not_running');
    END IF;

    IF _execution_token IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'blocked', true, 'reason', 'missing_execution_token');
    END IF;

    IF _job.execution_token IS NULL OR _job.execution_token <> _execution_token THEN
      RETURN jsonb_build_object('ok', false, 'blocked', true, 'reason', 'stale_execution_token');
    END IF;

    SELECT * INTO _charge
    FROM public.scan_credit_charges
    WHERE scan_job_id = _job_id AND user_id = _user_id
    FOR UPDATE;

    IF FOUND THEN
      IF _charge.debit_status = 'refunded' THEN
        RETURN jsonb_build_object('ok', false, 'blocked', true, 'reason', 'job_already_refunded', 'charge_id', _charge.id);
      END IF;
      IF _charge.debit_status = 'completed' AND _charge.trade_id IS NOT NULL THEN
        RETURN jsonb_build_object('ok', false, 'blocked', true, 'reason', 'job_already_done', 'trade_id', _charge.trade_id, 'charge_id', _charge.id);
      END IF;

      SELECT free_scans_remaining, onboarding_free_scans_used, onboarding_free_scans_granted
      INTO _rem, _used, _limit
      FROM public.profiles
      WHERE id = _user_id;

      RETURN jsonb_build_object(
        'ok', true,
        'already_debited', true,
        'charge_id', _charge.id,
        'used_free_scan', _charge.free_scan_consumed,
        'effective_cost', _charge.cost_credits,
        'continuation_credit_applied', COALESCE(_charge.continuation_credit_applied, 0),
        'continuation_source_charge_id', _charge.continuation_source_charge_id,
        'remaining', COALESCE(_rem, 0),
        'used', COALESCE(_used, 0),
        'limit', COALESCE(_limit, 0),
        'wallet_credits_deducted', _charge.wallet_credits_deducted,
        'subscription_credits_deducted', _charge.subscription_credits_deducted
      );
    END IF;
  ELSIF _direct_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('direct_scan:' || _user_id::text || ':' || _direct_key));

    SELECT * INTO _charge
    FROM public.scan_credit_charges
    WHERE user_id = _user_id
      AND idempotency_key = _direct_key
      AND scan_job_id IS NULL
    FOR UPDATE;

    IF FOUND THEN
      IF _charge.debit_status = 'completed' AND _charge.trade_id IS NOT NULL THEN
        RETURN jsonb_build_object(
          'ok', true,
          'already_completed', true,
          'charge_id', _charge.id,
          'trade_id', _charge.trade_id
        );
      END IF;
      IF _charge.debit_status = 'refunded' THEN
        RETURN jsonb_build_object('ok', false, 'blocked', true, 'reason', 'job_already_refunded', 'charge_id', _charge.id);
      END IF;
      RETURN jsonb_build_object('ok', false, 'blocked', true, 'reason', 'direct_scan_in_progress', 'charge_id', _charge.id);
    END IF;
  END IF;

  -- Sync any due daily subscription refill before checking subscription balance.
  PERFORM public.sync_subscription_refill(_user_id);

  SELECT * INTO _prof
  FROM public.profiles
  WHERE id = _user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'user_not_found';
  END IF;

  _limit := COALESCE(_prof.onboarding_free_scans_granted, 0);
  _exp := _prof.free_scans_expires_at;

  IF _exp IS NOT NULL AND _exp <= now() AND COALESCE(_prof.free_scans_remaining, 0) > 0 THEN
    UPDATE public.profiles
    SET free_scans_remaining = 0
    WHERE id = _user_id;
    _prof.free_scans_remaining := 0;
  END IF;

  -- Consume 1 onboarding free scan first when legitimately available.
  -- Free onboarding scans never claim paid continuation credits.
  IF _limit > 0
     AND COALESCE(_prof.free_scans_remaining, 0) > 0
     AND COALESCE(_prof.onboarding_free_scans_used, 0) < _limit THEN
    UPDATE public.profiles
    SET free_scans_remaining = free_scans_remaining - 1,
        onboarding_free_scans_used = onboarding_free_scans_used + 1
    WHERE id = _user_id
      AND onboarding_free_scans_granted > 0
      AND free_scans_remaining > 0
      AND onboarding_free_scans_used < onboarding_free_scans_granted
    RETURNING free_scans_remaining, onboarding_free_scans_used, onboarding_free_scans_granted
    INTO _rem, _used, _limit;

    IF _rem IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.onboarding_scan_events e
        WHERE e.user_id = _user_id AND e.step = _used
      ) THEN
        INSERT INTO public.onboarding_scan_events (user_id, step)
        VALUES (_user_id, _used);
      END IF;

      INSERT INTO public.credit_transactions (user_id, scan_job_id, type, amount, credit_source_type, description)
      VALUES (
        _user_id,
        _job_id,
        'free_scan',
        0,
        'free',
        'Free onboarding scan ' || _used::text || ' of ' || _limit::text
      )
      RETURNING id INTO _tx_id;

      INSERT INTO public.scan_credit_charges (
        scan_job_id,
        user_id,
        idempotency_key,
        cost_credits,
        wallet_credits_deducted,
        purchased_credits_deducted,
        referral_credits_deducted,
        subscription_credits_deducted,
        free_scan_consumed,
        image_sha256,
        continuation_pair,
        continuation_timeframe,
        debit_status,
        refund_status,
        debit_tx_id
      )
      VALUES (
        _job_id,
        _user_id,
        CASE WHEN _job_id IS NULL THEN _direct_key ELSE NULL END,
        0,
        0,
        0,
        0,
        0,
        true,
        _norm_sha,
        _norm_pair,
        _norm_tf,
        'debited',
        'none',
        _tx_id
      )
      RETURNING id INTO _charge_id;

      RETURN jsonb_build_object(
        'ok', true,
        'already_debited', false,
        'charge_id', _charge_id,
        'used_free_scan', true,
        'effective_cost', 0,
        'continuation_credit_applied', 0,
        'continuation_source_charge_id', NULL,
        'remaining', _rem,
        'used', _used,
        'limit', _limit,
        'wallet_credits_deducted', 0,
        'subscription_credits_deducted', 0
      );
    END IF;
  END IF;

  -- Paid debit path: resolve eligible same-image management continuation atomically under
  -- profiles row lock (before checking credits so 25-39 CR accounts succeed).
  _effective_cost := _cost;
  IF _norm_mode = 'management' AND _norm_pair IS NOT NULL AND _norm_tf IS NOT NULL AND _norm_sha IS NOT NULL THEN
    SELECT * INTO _cont_parent
    FROM public.scan_credit_charges
    WHERE user_id = _user_id
      AND continuation_eligible = true
      AND debit_status = 'completed'
      AND free_scan_consumed = false
      AND continuation_claimed_by_charge_id IS NULL
      AND continuation_expires_at IS NOT NULL
      AND continuation_expires_at > now()
      AND continuation_pair = _norm_pair
      AND continuation_timeframe = _norm_tf
      AND image_sha256 = _norm_sha
      AND GREATEST(
        COALESCE(cost_credits, 0) - (
          COALESCE(partial_refund_wallet_credits, 0) +
          COALESCE(partial_refund_subscription_credits, 0)
        ),
        0
      ) = 15
    ORDER BY completed_at DESC NULLS LAST, created_at DESC, id DESC
    LIMIT 1
    FOR UPDATE;

    IF FOUND THEN
      _effective_cost := LEAST(_cost, 25);
      _cont_credit := GREATEST(_cost - _effective_cost, 0);
      _cont_source_id := _cont_parent.id;
      _cont_expires_at := _cont_parent.continuation_expires_at;
    END IF;
  END IF;

  -- Enforce confirmed ceiling atomically without letting client-supplied _expected_cost
  -- ever reduce authoritative server pricing or leak credits/claims.
  IF _expected_cost IS NOT NULL AND _effective_cost > _expected_cost THEN
    RETURN jsonb_build_object(
      'ok', false,
      'blocked', true,
      'reason', 'continuation_price_changed',
      'current_cost', _effective_cost,
      'expected_cost', _expected_cost
    );
  END IF;

  _sub_avail := CASE
    WHEN _prof.subscription_expires_at IS NOT NULL AND _prof.subscription_expires_at > now()
      THEN COALESCE(_prof.subscription_credits, 0)
    ELSE 0
  END;
  _from_sub := LEAST(GREATEST(_sub_avail, 0), _effective_cost);
  _rest := _effective_cost - _from_sub;

  IF COALESCE(_prof.credits, 0) < _rest THEN
    RAISE EXCEPTION 'insufficient_credits';
  END IF;

  _free_wallet := GREATEST(COALESCE(_prof.credits, 0) - COALESCE(_prof.purchased_credits, 0), 0);
  _purchased_deducted := LEAST(COALESCE(_prof.purchased_credits, 0), GREATEST(_rest - _free_wallet, 0));
  _referral_deducted := LEAST(COALESCE(_prof.referral_credits, 0), _rest);

  UPDATE public.profiles
  SET subscription_credits = subscription_credits - _from_sub,
      credits = credits - _rest,
      referral_credits = GREATEST(referral_credits - _rest, 0),
      purchased_credits = GREATEST(COALESCE(purchased_credits, 0) - _purchased_deducted, 0)
  WHERE id = _user_id;

  SELECT ct.id INTO _sub_tx_id
  FROM public.credit_transactions ct
  WHERE ct.user_id = _user_id AND ct.type = 'subscription'
  ORDER BY ct.created_at DESC, ct.id DESC
  LIMIT 1;

  _src_type := CASE
    WHEN _from_sub >= _effective_cost THEN 'subscription'
    WHEN _purchased_deducted >= _effective_cost THEN 'purchased'
    WHEN _from_sub > 0 OR _purchased_deducted > 0 THEN 'mixed'
    ELSE 'free'
  END;

  _effective_desc := CASE
    WHEN _cont_source_id IS NOT NULL AND _cont_credit > 0
      THEN COALESCE(_description, 'AI management scan') || ' · 15 CR review credit applied'
    ELSE COALESCE(_description, 'AI trade scan')
  END;

  INSERT INTO public.credit_transactions (user_id, scan_job_id, type, amount, description, credit_source_type)
  VALUES (
    _user_id,
    _job_id,
    'scan',
    -_effective_cost,
    _effective_desc,
    _src_type
  )
  RETURNING id INTO _tx_id;

  INSERT INTO public.scan_credit_charges (
    scan_job_id,
    user_id,
    idempotency_key,
    cost_credits,
    wallet_credits_deducted,
    purchased_credits_deducted,
    referral_credits_deducted,
    subscription_credits_deducted,
    free_scan_consumed,
    subscription_plan_snapshot,
    subscription_daily_credits_snapshot,
    subscription_expires_at_snapshot,
    subscription_refill_on_snapshot,
    subscription_next_refill_at_snapshot,
    subscription_tx_id_snapshot,
    image_sha256,
    continuation_pair,
    continuation_timeframe,
    continuation_source_charge_id,
    continuation_credit_applied,
    debit_status,
    refund_status,
    debit_tx_id
  )
  VALUES (
    _job_id,
    _user_id,
    CASE WHEN _job_id IS NULL THEN _direct_key ELSE NULL END,
    _effective_cost,
    _rest,
    _purchased_deducted,
    _referral_deducted,
    _from_sub,
    false,
    _prof.subscription_plan,
    _prof.subscription_daily_credits,
    _prof.subscription_expires_at,
    _prof.subscription_last_refill_on,
    _prof.subscription_next_refill_at,
    _sub_tx_id,
    _norm_sha,
    _norm_pair,
    _norm_tf,
    _cont_source_id,
    _cont_credit,
    'debited',
    'none',
    _tx_id
  )
  RETURNING id INTO _charge_id;

  IF _cont_source_id IS NOT NULL THEN
    UPDATE public.scan_credit_charges
    SET continuation_claimed_by_charge_id = _charge_id
    WHERE id = _cont_source_id
      AND continuation_claimed_by_charge_id IS NULL;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'continuation_already_claimed';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'already_debited', false,
    'charge_id', _charge_id,
    'used_free_scan', false,
    'effective_cost', _effective_cost,
    'continuation_credit_applied', _cont_credit,
    'continuation_source_charge_id', _cont_source_id,
    'continuation_expires_at', _cont_expires_at,
    'wallet_credits_deducted', _rest,
    'purchased_credits_deducted', _purchased_deducted,
    'referral_credits_deducted', _referral_deducted,
    'subscription_credits_deducted', _from_sub
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.authorize_scan_job_debit(uuid, uuid, integer, text, uuid, text, text, text, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.authorize_scan_job_debit(uuid, uuid, integer, text, uuid, text, text, text, text, text, integer) TO service_role;

-- Update persist_completed_scan_trade (add optional _image_sha256) to preserve 0046 partial WAIT
-- settlement while marking eligible 15 CR paid existing-position advisories for 30m continuation.
DROP FUNCTION IF EXISTS public.persist_completed_scan_trade(uuid, uuid, uuid, uuid, jsonb, jsonb, integer, text);

CREATE OR REPLACE FUNCTION public.persist_completed_scan_trade(
  _job_id uuid,
  _charge_id uuid,
  _user_id uuid,
  _execution_token uuid,
  _trade jsonb,
  _job_result jsonb DEFAULT NULL,
  _partial_refund_target_retained integer DEFAULT NULL,
  _partial_refund_reason text DEFAULT NULL,
  _image_sha256 text DEFAULT NULL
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
  _completed_at timestamptz;
  _eff_sha text;
  _eff_pair text;
  _eff_tf text;
  _scan_mode text;
  _trade_mode text;
  _trade_type text;
  _req_ctx text;
  _exec_status text;
  _reused_blocked boolean;
  _cont_eligible boolean := false;
  _cont_expires_at timestamptz := NULL;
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
        'subscription_refunded', COALESCE(_charge.partial_refund_subscription_credits, 0),
        'continuation_credit_applied', COALESCE(_charge.continuation_credit_applied, 0),
        'continuation_source_charge_id', _charge.continuation_source_charge_id,
        'management_continuation_eligible', COALESCE(_charge.continuation_eligible, false),
        'management_continuation_expires_at', _charge.continuation_expires_at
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
      'subscription_refunded', COALESCE(_charge.partial_refund_subscription_credits, 0),
      'continuation_credit_applied', COALESCE(_charge.continuation_credit_applied, 0),
      'continuation_source_charge_id', _charge.continuation_source_charge_id,
      'management_continuation_eligible', COALESCE(_charge.continuation_eligible, false),
      'management_continuation_expires_at', _charge.continuation_expires_at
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

  _completed_at := COALESCE(_charge.completed_at, now());

  UPDATE public.scan_credit_charges
  SET debit_status = 'completed',
      refund_status = 'not_eligible_completed',
      trade_id = _trade_id,
      completed_at = _completed_at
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
  ELSE
    _settled_charged := CASE WHEN _charge.free_scan_consumed THEN 0 ELSE COALESCE(_charge.cost_credits, 0) END;
    _settled_refunded := 0;
  END IF;

  -- Determine paid 15 CR new_entry continuation eligibility from verified completed state.
  _eff_sha := NULLIF(lower(btrim(COALESCE(_image_sha256, _charge.image_sha256, ''))), '');
  _eff_pair := NULLIF(upper(btrim(COALESCE(_trade->>'pair', _charge.continuation_pair, ''))), '');
  _eff_tf := NULLIF(upper(btrim(COALESCE(_trade->>'timeframe', _charge.continuation_timeframe, ''))), '');
  _scan_mode := COALESCE(NULLIF(lower(btrim(_trade->>'scan_mode')), ''), 'entry');
  _trade_mode := COALESCE(NULLIF(lower(btrim(_job_result->>'mode')), ''), 'entry');
  _trade_type := COALESCE(NULLIF(btrim(_trade->>'trade_type'), ''), '');
  _req_ctx := COALESCE(_trade->'scan_audit'->>'request_context', '');
  _exec_status := COALESCE(_job_result->>'execution_status', _trade->'scan_audit'->>'execution_status', '');
  _reused_blocked := COALESCE((_job_result->>'reused_position_levels_blocked')::boolean, false);

  IF NOT _charge.free_scan_consumed
     AND _settled_charged = 15
     AND _scan_mode = 'entry'
     AND _trade_mode NOT IN ('management', 'binary')
     AND _trade_type <> 'Binary'
     AND _req_ctx = 'new_entry'
     AND _exec_status IN ('existing_position_hold', 'clarification_required')
     AND NOT _reused_blocked
     AND _eff_sha IS NOT NULL
     AND _eff_pair IS NOT NULL
     AND _eff_tf IS NOT NULL THEN
    _cont_eligible := true;
    _cont_expires_at := _completed_at + interval '30 minutes';

    UPDATE public.scan_credit_charges
    SET image_sha256 = _eff_sha,
        continuation_pair = _eff_pair,
        continuation_timeframe = _eff_tf,
        continuation_eligible = true,
        continuation_expires_at = _cont_expires_at
    WHERE id = _charge.id;
  ELSIF _eff_sha IS NOT NULL AND _charge.image_sha256 IS NULL THEN
    UPDATE public.scan_credit_charges
    SET image_sha256 = _eff_sha,
        continuation_pair = COALESCE(continuation_pair, _eff_pair),
        continuation_timeframe = COALESCE(continuation_timeframe, _eff_tf)
    WHERE id = _charge.id;
  END IF;

  IF _final_job_result IS NOT NULL THEN
    IF _partial_refund_target_retained IS NOT NULL AND NOT _charge.free_scan_consumed THEN
      _final_job_result := _final_job_result || jsonb_build_object(
        'charged_credits', _settled_charged,
        'refunded_credits', _settled_refunded,
        'refund_requested_credits', COALESCE((_partial_res->>'refund_requested_credits')::integer, 0),
        'refund_non_restorable_credits', COALESCE((_partial_res->>'refund_non_restorable_credits')::integer, 0),
        'partial_refund_status', COALESCE(_partial_res->>'partial_refund_status', 'none'),
        'partial_refund_wallet_credits', COALESCE((_partial_res->>'wallet_refunded')::integer, 0),
        'partial_refund_subscription_credits', COALESCE((_partial_res->>'subscription_refunded')::integer, 0)
      );
    ELSE
      _final_job_result := _final_job_result || jsonb_build_object(
        'charged_credits', _settled_charged,
        'refunded_credits', _settled_refunded
      );
    END IF;

    _final_job_result := _final_job_result || jsonb_build_object(
      'continuation_credit_applied', COALESCE(_charge.continuation_credit_applied, 0),
      'continuation_source_charge_id', _charge.continuation_source_charge_id,
      'management_continuation_eligible', _cont_eligible,
      'management_continuation_expires_at', _cont_expires_at
    );
  END IF;

  -- Synchronize authoritative settled billing onto trades.scan_audit->'reminder_sources'
  -- so both direct (no scan_job) and queued saved receipts reflect settled figures.
  UPDATE public.trades
  SET scan_audit = jsonb_set(
    COALESCE(scan_audit, '{}'::jsonb),
    '{reminder_sources}',
    COALESCE(scan_audit->'reminder_sources', '{}'::jsonb) || jsonb_build_object(
      'charged_credits', _settled_charged,
      'refunded_credits', _settled_refunded,
      'refund_requested_credits', COALESCE((_partial_res->>'refund_requested_credits')::integer, 0),
      'refund_non_restorable_credits', COALESCE((_partial_res->>'refund_non_restorable_credits')::integer, 0),
      'partial_refund_status', COALESCE(_partial_res->>'partial_refund_status', 'none'),
      'partial_refund_wallet_credits', COALESCE((_partial_res->>'wallet_refunded')::integer, 0),
      'partial_refund_subscription_credits', COALESCE((_partial_res->>'subscription_refunded')::integer, 0),
      'continuation_credit_applied', COALESCE(_charge.continuation_credit_applied, 0),
      'continuation_source_charge_id', _charge.continuation_source_charge_id,
      'management_continuation_eligible', _cont_eligible,
      'management_continuation_expires_at', _cont_expires_at
    ),
    true
  )
  WHERE id = _trade_id AND user_id = _user_id;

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
    'subscription_refunded', COALESCE((_partial_res->>'subscription_refunded')::integer, 0),
    'continuation_credit_applied', COALESCE(_charge.continuation_credit_applied, 0),
    'continuation_source_charge_id', _charge.continuation_source_charge_id,
    'management_continuation_eligible', _cont_eligible,
    'management_continuation_expires_at', _cont_expires_at
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.persist_completed_scan_trade(uuid, uuid, uuid, uuid, jsonb, jsonb, integer, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.persist_completed_scan_trade(uuid, uuid, uuid, uuid, jsonb, jsonb, integer, text, text) TO service_role;

-- Update refund_failed_scan_job to release any continuation claim on its parent charge ONLY
-- while the parent's 30-minute continuation window is still active.
CREATE OR REPLACE FUNCTION public.refund_failed_scan_job(
  _job_id uuid,
  _user_id uuid,
  _reason text DEFAULT NULL,
  _charge_id uuid DEFAULT NULL,
  _mark_error_code text DEFAULT NULL,
  _force_stale_timeout boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _job public.scan_jobs%ROWTYPE;
  _charge public.scan_credit_charges%ROWTYPE;
  _prof public.profiles%ROWTYPE;
  _matched_trade_id uuid;
  _can_restore_free boolean;
  _free_restored boolean := false;
  _wallet_to_restore integer := 0;
  _purchased_to_restore integer := 0;
  _referral_to_restore integer := 0;
  _sub_to_restore integer := 0;
  _sub_capped boolean := false;
  _sub_boundary_blocked boolean := false;
  _sub_eligible boolean := false;
  _current_sub_tx_id uuid;
  _total_restored integer := 0;
  _refund_status text;
  _refund_tx_id uuid;
  _src_type text;
  _prior_confirmed boolean := false;
  _released_count integer := 0;
  _cont_released boolean := false;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'missing_user';
  END IF;

  IF _job_id IS NULL AND _charge_id IS NULL THEN
    RETURN jsonb_build_object('refunded', false, 'confirmed', false, 'reason', 'missing_scan_identifier');
  END IF;

  IF _job_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('scan_job:' || _job_id::text));

    SELECT * INTO _job
    FROM public.scan_jobs
    WHERE id = _job_id AND user_id = _user_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('refunded', false, 'confirmed', false, 'reason', 'job_not_found');
    END IF;

    IF _job.status = 'done' OR _job.trade_id IS NOT NULL THEN
      UPDATE public.scan_credit_charges
      SET debit_status = 'completed',
          refund_status = 'not_eligible_completed',
          trade_id = COALESCE(trade_id, _job.trade_id),
          completed_at = COALESCE(completed_at, now())
      WHERE scan_job_id = _job_id AND user_id = _user_id AND debit_status = 'debited';
      RETURN jsonb_build_object('refunded', false, 'confirmed', false, 'reason', 'job_completed', 'trade_id', _job.trade_id);
    END IF;

    SELECT t.id INTO _matched_trade_id
    FROM public.trades t
    WHERE t.user_id = _user_id
      AND t.scan_audit->>'scan_job_id' = _job_id::text
    ORDER BY t.created_at DESC
    LIMIT 1;

    IF _matched_trade_id IS NOT NULL THEN
      UPDATE public.scan_jobs
      SET status = 'done',
          trade_id = _matched_trade_id,
          error_code = NULL,
          finished_at = COALESCE(finished_at, now())
      WHERE id = _job_id AND user_id = _user_id;

      UPDATE public.scan_credit_charges
      SET debit_status = 'completed',
          refund_status = 'not_eligible_completed',
          trade_id = COALESCE(trade_id, _matched_trade_id),
          completed_at = COALESCE(completed_at, now())
      WHERE scan_job_id = _job_id AND user_id = _user_id AND debit_status = 'debited';

      RETURN jsonb_build_object(
        'refunded', false,
        'confirmed', false,
        'reason', 'saved_trade_found',
        'recovered_trade_id', _matched_trade_id
      );
    END IF;

    IF _job.status = 'running' AND _force_stale_timeout THEN
      IF _job.started_at IS NULL OR _job.started_at >= now() - interval '3 minutes' THEN
        RETURN jsonb_build_object('refunded', false, 'confirmed', false, 'reason', 'job_still_active');
      END IF;
    END IF;

    IF _job.status IN ('queued', 'running') THEN
      UPDATE public.scan_jobs
      SET status = 'error',
          error_code = COALESCE(_mark_error_code, error_code, 'analysis_failed'),
          finished_at = COALESCE(finished_at, now())
      WHERE id = _job_id AND user_id = _user_id;
    END IF;

    IF _charge_id IS NOT NULL THEN
      SELECT * INTO _charge
      FROM public.scan_credit_charges
      WHERE id = _charge_id AND scan_job_id = _job_id AND user_id = _user_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RETURN jsonb_build_object('refunded', false, 'confirmed', false, 'reason', 'charge_job_mismatch');
      END IF;
    ELSE
      SELECT * INTO _charge
      FROM public.scan_credit_charges
      WHERE scan_job_id = _job_id AND user_id = _user_id
      FOR UPDATE;
    END IF;
  ELSE
    PERFORM pg_advisory_xact_lock(hashtext('direct_charge:' || _charge_id::text));

    SELECT * INTO _charge
    FROM public.scan_credit_charges
    WHERE id = _charge_id
      AND user_id = _user_id
      AND scan_job_id IS NULL
    FOR UPDATE;

    IF FOUND THEN
      SELECT t.id INTO _matched_trade_id
      FROM public.trades t
      WHERE t.user_id = _user_id
        AND t.scan_audit->>'direct_charge_id' = _charge.id::text
      ORDER BY t.created_at DESC
      LIMIT 1;

      IF _matched_trade_id IS NOT NULL THEN
        UPDATE public.scan_credit_charges
        SET debit_status = 'completed',
            refund_status = 'not_eligible_completed',
            trade_id = COALESCE(trade_id, _matched_trade_id),
            completed_at = COALESCE(completed_at, now())
        WHERE id = _charge.id AND debit_status = 'debited';
        RETURN jsonb_build_object(
          'refunded', false,
          'confirmed', false,
          'reason', 'saved_trade_found',
          'recovered_trade_id', _matched_trade_id
        );
      END IF;
    END IF;
  END IF;

  IF _charge.id IS NULL THEN
    RETURN jsonb_build_object('refunded', false, 'confirmed', false, 'no_debit', true, 'reason', 'no_debit_recorded');
  END IF;

  IF _charge.debit_status = 'completed' OR _charge.trade_id IS NOT NULL THEN
    RETURN jsonb_build_object('refunded', false, 'confirmed', false, 'reason', 'already_completed', 'trade_id', _charge.trade_id);
  END IF;

  IF _charge.debit_status = 'refunded' THEN
    _prior_confirmed := _charge.refund_status IN (
      'refunded',
      'free_scan_restored',
      'partial_wallet_only_sub_expired',
      'partial_sub_capped'
    ) AND (
      _charge.free_scan_restored
      OR COALESCE(_charge.refunded_wallet_credits, 0) > 0
      OR COALESCE(_charge.refunded_subscription_credits, 0) > 0
    );
    RETURN jsonb_build_object(
      'refunded', false,
      'already_refunded', true,
      'confirmed', _prior_confirmed,
      'refund_status', _charge.refund_status,
      'wallet_refunded', _charge.refunded_wallet_credits,
      'subscription_refunded', _charge.refunded_subscription_credits,
      'free_scan_restored', _charge.free_scan_restored
    );
  END IF;

  IF NOT _charge.free_scan_consumed AND _charge.subscription_credits_deducted > 0 THEN
    PERFORM public.sync_subscription_refill(_user_id);
  END IF;

  SELECT * INTO _prof
  FROM public.profiles
  WHERE id = _user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'user_not_found';
  END IF;

  IF _charge.free_scan_consumed THEN
    IF _prof.free_scans_expires_at IS NOT NULL
       AND _prof.free_scans_expires_at <= now()
       AND COALESCE(_prof.free_scans_remaining, 0) > 0 THEN
      UPDATE public.profiles SET free_scans_remaining = 0 WHERE id = _user_id;
      _prof.free_scans_remaining := 0;
    END IF;

    _can_restore_free := COALESCE(_prof.onboarding_free_scans_granted, 0) > 0
      AND COALESCE(_prof.onboarding_free_scans_used, 0) > 0
      AND COALESCE(_prof.free_scans_remaining, 0) < _prof.onboarding_free_scans_granted
      AND (_prof.free_scans_expires_at IS NULL OR _prof.free_scans_expires_at > now());

    IF _can_restore_free THEN
      UPDATE public.profiles
      SET free_scans_remaining = LEAST(free_scans_remaining + 1, onboarding_free_scans_granted),
          onboarding_free_scans_used = GREATEST(onboarding_free_scans_used - 1, 0)
      WHERE id = _user_id;
      _free_restored := true;

      INSERT INTO public.credit_transactions (user_id, scan_job_id, type, amount, credit_source_type, description)
      VALUES (
        _user_id,
        _job_id,
        'refund',
        0,
        'free',
        'Scan failure refund · Free onboarding scan restored · ' || left(COALESCE(_reason, 'Scan failed'), 80)
      )
      RETURNING id INTO _refund_tx_id;

      _refund_status := 'free_scan_restored';
    ELSE
      _free_restored := false;
      _refund_status := 'free_scan_not_restored';
    END IF;

    UPDATE public.scan_credit_charges
    SET debit_status = 'refunded',
        refund_status = _refund_status,
        free_scan_restored = _free_restored,
        refund_reason = left(COALESCE(_reason, 'Scan failed'), 200),
        refunded_at = now(),
        refund_tx_id = _refund_tx_id
    WHERE id = _charge.id;

    RETURN jsonb_build_object(
      'refunded', _free_restored,
      'already_refunded', false,
      'confirmed', _free_restored,
      'refund_status', _refund_status,
      'wallet_refunded', 0,
      'subscription_refunded', 0,
      'free_scan_restored', _free_restored,
      'continuation_released', false
    );
  END IF;

  _wallet_to_restore := COALESCE(_charge.wallet_credits_deducted, 0);
  IF _wallet_to_restore > 0 THEN
    _purchased_to_restore := COALESCE(_charge.purchased_credits_deducted, 0);
    _referral_to_restore := COALESCE(_charge.referral_credits_deducted, 0);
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

  IF COALESCE(_charge.subscription_credits_deducted, 0) > 0 THEN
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
        _charge.subscription_credits_deducted,
        GREATEST(COALESCE(_prof.subscription_daily_credits, 0) - COALESCE(_prof.subscription_credits, 0), 0)
      );
      _sub_capped := (_sub_to_restore < _charge.subscription_credits_deducted);
      IF _sub_to_restore > 0 THEN
        UPDATE public.profiles
        SET subscription_credits = subscription_credits + _sub_to_restore
        WHERE id = _user_id;
      END IF;
    ELSE
      _sub_to_restore := 0;
      _sub_boundary_blocked := true;
    END IF;
  END IF;

  _total_restored := _wallet_to_restore + _sub_to_restore;

  _refund_status := CASE
    WHEN _total_restored = 0 AND _sub_boundary_blocked THEN 'sub_expired_not_restored'
    WHEN _total_restored = 0 THEN 'partial_sub_capped'
    WHEN _sub_boundary_blocked THEN 'partial_wallet_only_sub_expired'
    WHEN _sub_capped THEN 'partial_sub_capped'
    ELSE 'refunded'
  END;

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
      _job_id,
      'refund',
      _total_restored,
      _src_type,
      CASE
        WHEN _refund_status = 'partial_wallet_only_sub_expired'
          THEN 'Scan failure refund (partial · subscription period ended) · ' || left(COALESCE(_reason, 'Scan failed'), 75)
        WHEN _refund_status = 'partial_sub_capped'
          THEN 'Scan failure refund (partial · capped by daily allowance) · ' || left(COALESCE(_reason, 'Scan failed'), 75)
        ELSE 'Scan failure refund · ' || left(COALESCE(_reason, 'Scan failed'), 100)
      END
    )
    RETURNING id INTO _refund_tx_id;
  END IF;

  UPDATE public.scan_credit_charges
  SET debit_status = 'refunded',
      refund_status = _refund_status,
      refunded_wallet_credits = _wallet_to_restore,
      refunded_purchased_credits = _purchased_to_restore,
      refunded_referral_credits = _referral_to_restore,
      refunded_subscription_credits = _sub_to_restore,
      refund_reason = left(COALESCE(_reason, 'Scan failed'), 200),
      refunded_at = now(),
      refund_tx_id = _refund_tx_id
  WHERE id = _charge.id;

  IF _charge.continuation_source_charge_id IS NOT NULL THEN
    UPDATE public.scan_credit_charges
    SET continuation_claimed_by_charge_id = NULL
    WHERE id = _charge.continuation_source_charge_id
      AND user_id = _user_id
      AND continuation_claimed_by_charge_id = _charge.id
      AND debit_status = 'completed'
      AND continuation_eligible = true
      AND continuation_expires_at IS NOT NULL
      AND continuation_expires_at > now();

    GET DIAGNOSTICS _released_count = ROW_COUNT;
    _cont_released := (_released_count > 0);
  END IF;

  RETURN jsonb_build_object(
    'refunded', (_total_restored > 0),
    'already_refunded', false,
    'confirmed', (_total_restored > 0),
    'partial_refund', (_refund_status IN ('partial_wallet_only_sub_expired', 'partial_sub_capped') AND _total_restored > 0),
    'refund_status', _refund_status,
    'wallet_refunded', _wallet_to_restore,
    'subscription_refunded', _sub_to_restore,
    'free_scan_restored', false,
    'subscription_boundary_skipped', _sub_boundary_blocked,
    'continuation_released', _cont_released
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.refund_failed_scan_job(uuid, uuid, text, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refund_failed_scan_job(uuid, uuid, text, uuid, text, boolean) TO service_role;
