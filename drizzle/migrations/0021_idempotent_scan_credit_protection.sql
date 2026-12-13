-- Phase 8D-2: Idempotent Scan Credit Protection & Job-Level Accounting
-- Adds atomic job-level debit/refund ledger (`public.scan_credit_charges`),
-- idempotency keys & execution fencing on `public.scan_jobs`, scan-job linkage on
-- `public.credit_transactions`, service_role-only transactional RPCs with strict
-- token/charge/state fencing, bounded stale-job reconciliation, and transition
-- hardening of legacy credit/job RPCs.

ALTER TABLE public.scan_jobs
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS execution_token uuid;

CREATE UNIQUE INDEX IF NOT EXISTS scan_jobs_user_idempotency_key_uidx
  ON public.scan_jobs (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE public.credit_transactions
  ADD COLUMN IF NOT EXISTS scan_job_id uuid REFERENCES public.scan_jobs(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS credit_transactions_scan_job_id_idx
  ON public.credit_transactions (scan_job_id)
  WHERE scan_job_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS credit_transactions_scan_debit_job_uidx
  ON public.credit_transactions (scan_job_id)
  WHERE scan_job_id IS NOT NULL AND type IN ('scan', 'free_scan');

CREATE UNIQUE INDEX IF NOT EXISTS credit_transactions_scan_fail_refund_job_uidx
  ON public.credit_transactions (scan_job_id)
  WHERE scan_job_id IS NOT NULL AND type = 'refund' AND description LIKE 'Scan failure refund%';

CREATE TABLE IF NOT EXISTS public.scan_credit_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scan_job_id uuid UNIQUE REFERENCES public.scan_jobs(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  trade_id uuid REFERENCES public.trades(id) ON DELETE SET NULL,
  idempotency_key text,
  cost_credits integer NOT NULL DEFAULT 0 CHECK (cost_credits >= 0),
  wallet_credits_deducted integer NOT NULL DEFAULT 0 CHECK (wallet_credits_deducted >= 0),
  purchased_credits_deducted integer NOT NULL DEFAULT 0 CHECK (purchased_credits_deducted >= 0),
  referral_credits_deducted integer NOT NULL DEFAULT 0 CHECK (referral_credits_deducted >= 0),
  subscription_credits_deducted integer NOT NULL DEFAULT 0 CHECK (subscription_credits_deducted >= 0),
  free_scan_consumed boolean NOT NULL DEFAULT false,
  subscription_plan_snapshot text,
  subscription_daily_credits_snapshot integer,
  subscription_expires_at_snapshot timestamptz,
  subscription_refill_on_snapshot date,
  subscription_next_refill_at_snapshot timestamptz,
  subscription_tx_id_snapshot uuid,
  debit_status text NOT NULL DEFAULT 'debited'
    CHECK (debit_status IN ('debited', 'completed', 'refunded')),
  refund_status text NOT NULL DEFAULT 'none'
    CHECK (refund_status IN (
      'none',
      'refunded',
      'free_scan_restored',
      'free_scan_not_restored',
      'partial_wallet_only_sub_expired',
      'partial_sub_capped',
      'sub_expired_not_restored',
      'not_eligible_completed'
    )),
  refunded_wallet_credits integer NOT NULL DEFAULT 0 CHECK (refunded_wallet_credits >= 0),
  refunded_purchased_credits integer NOT NULL DEFAULT 0 CHECK (refunded_purchased_credits >= 0),
  refunded_referral_credits integer NOT NULL DEFAULT 0 CHECK (refunded_referral_credits >= 0),
  refunded_subscription_credits integer NOT NULL DEFAULT 0 CHECK (refunded_subscription_credits >= 0),
  free_scan_restored boolean NOT NULL DEFAULT false,
  refund_reason text,
  refunded_at timestamptz,
  completed_at timestamptz,
  debit_tx_id uuid REFERENCES public.credit_transactions(id) ON DELETE SET NULL,
  refund_tx_id uuid REFERENCES public.credit_transactions(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS scan_credit_charges_user_idempotency_key_uidx
  ON public.scan_credit_charges (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS scan_credit_charges_user_created_idx
  ON public.scan_credit_charges (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS scan_credit_charges_open_debited_idx
  ON public.scan_credit_charges (debit_status, created_at DESC)
  WHERE debit_status = 'debited';

DROP TRIGGER IF EXISTS scan_credit_charges_set_updated_at ON public.scan_credit_charges;
CREATE TRIGGER scan_credit_charges_set_updated_at
  BEFORE UPDATE ON public.scan_credit_charges
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

ALTER TABLE public.scan_credit_charges ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "own scan credit charges select" ON public.scan_credit_charges;
CREATE POLICY "own scan credit charges select"
  ON public.scan_credit_charges
  FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id);

REVOKE INSERT, UPDATE, DELETE ON public.scan_credit_charges FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.scan_credit_charges TO authenticated;
GRANT ALL ON public.scan_credit_charges TO service_role;

-- Atomically authorizes and records a scan debit (free onboarding scan OR paid
-- subscription/wallet credits). Queued scans (`_job_id IS NOT NULL`) strictly
-- require `status = 'running'` and a non-null matching `execution_token`.
-- Direct scans (`_job_id IS NULL`) record an explicit direct charge and optional
-- idempotency key so retries cannot bypass billing or produce duplicate trades.
CREATE OR REPLACE FUNCTION public.authorize_scan_job_debit(
  _job_id uuid,
  _user_id uuid,
  _cost integer,
  _description text DEFAULT NULL,
  _execution_token uuid DEFAULT NULL,
  _idempotency_key text DEFAULT NULL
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
  _direct_key text := NULLIF(trim(COALESCE(_idempotency_key, '')), '');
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
      -- Avoid duplicating step milestones when an earlier free scan was restored.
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
        'remaining', _rem,
        'used', _used,
        'limit', _limit,
        'wallet_credits_deducted', 0,
        'subscription_credits_deducted', 0
      );
    END IF;
  END IF;

  -- Paid debit path: active subscription credits first, then non-purchased wallet,
  -- then purchased wallet credits (matching existing spend_purchased_portion).
  _sub_avail := CASE
    WHEN _prof.subscription_expires_at IS NOT NULL AND _prof.subscription_expires_at > now()
      THEN COALESCE(_prof.subscription_credits, 0)
    ELSE 0
  END;
  _from_sub := LEAST(GREATEST(_sub_avail, 0), _cost);
  _rest := _cost - _from_sub;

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
    WHEN _from_sub >= _cost THEN 'subscription'
    WHEN _purchased_deducted >= _cost THEN 'purchased'
    WHEN _from_sub > 0 OR _purchased_deducted > 0 THEN 'mixed'
    ELSE 'free'
  END;

  INSERT INTO public.credit_transactions (user_id, scan_job_id, type, amount, description, credit_source_type)
  VALUES (
    _user_id,
    _job_id,
    'scan',
    -_cost,
    COALESCE(_description, 'AI trade scan'),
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
    debit_status,
    refund_status,
    debit_tx_id
  )
  VALUES (
    _job_id,
    _user_id,
    CASE WHEN _job_id IS NULL THEN _direct_key ELSE NULL END,
    _cost,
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
    'debited',
    'none',
    _tx_id
  )
  RETURNING id INTO _charge_id;

  RETURN jsonb_build_object(
    'ok', true,
    'already_debited', false,
    'charge_id', _charge_id,
    'used_free_scan', false,
    'wallet_credits_deducted', _rest,
    'purchased_credits_deducted', _purchased_deducted,
    'referral_credits_deducted', _referral_deducted,
    'subscription_credits_deducted', _from_sub
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.authorize_scan_job_debit(uuid, uuid, integer, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.authorize_scan_job_debit(uuid, uuid, integer, text, uuid, text) TO service_role;

-- Atomically persists a completed `trades` row, seals the job credit charge as
-- `completed`, and transitions `scan_jobs` to `done`. Enforces strict running state,
-- non-null matching execution token (for queued jobs), strict charge-to-job/user
-- ownership matching (never permissive OR), and never allows uncharged inserts.
CREATE OR REPLACE FUNCTION public.persist_completed_scan_trade(
  _job_id uuid,
  _charge_id uuid,
  _user_id uuid,
  _execution_token uuid,
  _trade jsonb,
  _job_result jsonb DEFAULT NULL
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
      RETURN jsonb_build_object('ok', true, 'already_completed', true, 'aborted', false, 'trade_id', _job.trade_id);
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
    IF _job_id IS NOT NULL AND _job.status <> 'done' THEN
      UPDATE public.scan_jobs
      SET status = 'done',
          trade_id = _charge.trade_id,
          result = COALESCE(_job_result, result),
          error_code = NULL,
          finished_at = COALESCE(finished_at, now())
      WHERE id = _job_id AND user_id = _user_id;
    END IF;
    RETURN jsonb_build_object('ok', true, 'already_completed', true, 'aborted', false, 'trade_id', _charge.trade_id);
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

  IF _job_id IS NOT NULL THEN
    UPDATE public.scan_jobs
    SET status = 'done',
        trade_id = _trade_id,
        result = COALESCE(_job_result, result),
        error_code = NULL,
        finished_at = COALESCE(finished_at, now())
    WHERE id = _job_id AND user_id = _user_id;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'already_completed', false,
    'aborted', false,
    'trade_id', _trade_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.persist_completed_scan_trade(uuid, uuid, uuid, uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.persist_completed_scan_trade(uuid, uuid, uuid, uuid, jsonb, jsonb) TO service_role;

-- Idempotently refunds an unsuccessful, uncompleted scan job or direct charge
-- back to its exact source accounts without reviving expired/revoked free scans,
-- without converting expired/rolled-over/renewed subscription allowances into wallet
-- credits, and without describing zero or partial refunds as full refunds.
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
  _current_sub_tx_id uuid;
  _wallet_to_restore integer := 0;
  _purchased_to_restore integer := 0;
  _referral_to_restore integer := 0;
  _sub_to_restore integer := 0;
  _total_restored integer := 0;
  _sub_eligible boolean := false;
  _sub_boundary_blocked boolean := false;
  _sub_capped boolean := false;
  _free_restored boolean := false;
  _can_restore_free boolean := false;
  _refund_status text := 'refunded';
  _src_type text := 'free';
  _refund_tx_id uuid;
  _prior_confirmed boolean := false;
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

    -- Already completed jobs are never eligible for failure refunds.
    IF _job.status = 'done' OR _job.trade_id IS NOT NULL THEN
      UPDATE public.scan_credit_charges
      SET debit_status = 'completed',
          refund_status = 'not_eligible_completed',
          trade_id = COALESCE(trade_id, _job.trade_id),
          completed_at = COALESCE(completed_at, now())
      WHERE scan_job_id = _job_id AND user_id = _user_id AND debit_status = 'debited';
      RETURN jsonb_build_object('refunded', false, 'confirmed', false, 'reason', 'job_completed', 'trade_id', _job.trade_id);
    END IF;

    -- Saved trade recovery always wins over erroneous timeout states.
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

    -- A timeout claim cannot refund a job that is still actively inside its execution window.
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

    -- Strict charge binding: if both job ID and charge ID are supplied, they must
    -- refer to the exact same charge row and owner (no permissive OR matching).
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
    -- Direct scan refund (_job_id IS NULL, _charge_id IS NOT NULL)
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

  -- Sync subscription refill/expiry state BEFORE locking profile so expiry/rollover boundaries are exact.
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
    -- Preserve expiry & entitlement rules: never revive expired or revoked free scans.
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
      'free_scan_restored', _free_restored
    );
  END IF;

  -- Paid refund: restore wallet credits unconditionally with purchased <= credits invariant;
  -- restore subscription credits ONLY within the exact same subscription entitlement & UTC daily refill cycle.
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

  RETURN jsonb_build_object(
    'refunded', (_total_restored > 0),
    'already_refunded', false,
    'confirmed', (_total_restored > 0),
    'partial_refund', (_refund_status IN ('partial_wallet_only_sub_expired', 'partial_sub_capped') AND _total_restored > 0),
    'refund_status', _refund_status,
    'wallet_refunded', _wallet_to_restore,
    'subscription_refunded', _sub_to_restore,
    'free_scan_restored', false,
    'subscription_boundary_skipped', _sub_boundary_blocked
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.refund_failed_scan_job(uuid, uuid, text, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refund_failed_scan_job(uuid, uuid, text, uuid, text, boolean) TO service_role;

-- Update claim_scan_job so stale running jobs reconcile completed trades first
-- and otherwise invoke idempotent refund_failed_scan_job, while minting an
-- execution_token on every newly claimed run.
CREATE OR REPLACE FUNCTION public.claim_scan_job(_job_id uuid, _max_running integer DEFAULT 25)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _running integer;
  _status text;
  _stale record;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('scan_job_slots'));

  SELECT status INTO _status FROM public.scan_jobs WHERE id = _job_id AND user_id = _uid FOR UPDATE;
  IF _status IS NULL THEN RAISE EXCEPTION 'job_not_found'; END IF;
  IF _status <> 'queued' THEN RETURN false; END IF;

  -- Stale running jobs (>3 minutes) either recover an already-saved trade or
  -- transition atomically to timeout + source-matched credit refund.
  FOR _stale IN
    SELECT id, user_id
    FROM public.scan_jobs
    WHERE status = 'running' AND started_at < now() - interval '3 minutes'
    ORDER BY started_at ASC
    LIMIT 25
  LOOP
    PERFORM public.refund_failed_scan_job(
      _stale.id,
      _stale.user_id,
      'Job timed out before completion',
      NULL,
      'timeout',
      true
    );
  END LOOP;

  SELECT count(*) INTO _running FROM public.scan_jobs WHERE status = 'running';
  IF _running >= GREATEST(_max_running, 1) THEN RETURN false; END IF;

  UPDATE public.scan_jobs
    SET status = 'running',
        started_at = now(),
        attempts = attempts + 1,
        execution_token = gen_random_uuid()
    WHERE id = _job_id;
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_scan_job(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_scan_job(uuid, integer) TO authenticated, service_role;

-- Bounded standalone reconciliation RPC for interrupted/stale jobs & direct charges,
-- usable even if no subsequent user scan submits a job. Safe against overlap and
-- guaranteed never to refund an already-completed analysis.
CREATE OR REPLACE FUNCTION public.reconcile_stale_scan_jobs(
  _limit integer DEFAULT 25,
  _stale_after_seconds integer DEFAULT 210
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _cap integer := LEAST(GREATEST(COALESCE(_limit, 25), 1), 100);
  _stale_secs integer := GREATEST(COALESCE(_stale_after_seconds, 210), 180);
  _scanned integer := 0;
  _recovered integer := 0;
  _refunded integer := 0;
  _skipped integer := 0;
  _rec record;
  _res jsonb;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('reconcile_stale_scan_jobs')) THEN
    RETURN jsonb_build_object(
      'skipped_busy', true,
      'scanned', 0,
      'recovered_completed', 0,
      'refunded', 0,
      'skipped', 0
    );
  END IF;

  -- 1. Reconcile stale running jobs and error jobs that still hold an open 'debited' charge.
  FOR _rec IN
    SELECT j.id, j.user_id, j.status
    FROM public.scan_jobs j
    WHERE (
        j.status = 'running'
        AND j.started_at IS NOT NULL
        AND j.started_at < now() - make_interval(secs => _stale_secs)
      )
      OR (
        j.status = 'error'
        AND EXISTS (
          SELECT 1 FROM public.scan_credit_charges sc
          WHERE sc.scan_job_id = j.id AND sc.debit_status = 'debited'
        )
      )
    ORDER BY COALESCE(j.started_at, j.created_at) ASC
    LIMIT _cap
  LOOP
    _scanned := _scanned + 1;
    _res := public.refund_failed_scan_job(
      _rec.id,
      _rec.user_id,
      CASE WHEN _rec.status = 'running' THEN 'Interrupted scan timed out' ELSE 'Failed scan charge reconciled' END,
      NULL,
      CASE WHEN _rec.status = 'running' THEN 'timeout' ELSE NULL END,
      (_rec.status = 'running')
    );
    IF COALESCE(_res->>'reason', '') IN ('saved_trade_found', 'job_completed') THEN
      _recovered := _recovered + 1;
    ELSIF COALESCE((_res->>'refunded')::boolean, false) THEN
      _refunded := _refunded + 1;
    ELSE
      _skipped := _skipped + 1;
    END IF;
  END LOOP;

  -- 2. Reconcile any orphaned direct charges (no scan_job_id) still 'debited' past stale threshold.
  IF _scanned < _cap THEN
    FOR _rec IN
      SELECT sc.id AS charge_id, sc.user_id
      FROM public.scan_credit_charges sc
      WHERE sc.scan_job_id IS NULL
        AND sc.debit_status = 'debited'
        AND sc.created_at < now() - make_interval(secs => _stale_secs)
      ORDER BY sc.created_at ASC
      LIMIT (_cap - _scanned)
    LOOP
      _scanned := _scanned + 1;
      _res := public.refund_failed_scan_job(
        NULL,
        _rec.user_id,
        'Interrupted direct scan reconciled',
        _rec.charge_id,
        NULL,
        false
      );
      IF COALESCE(_res->>'reason', '') = 'saved_trade_found' THEN
        _recovered := _recovered + 1;
      ELSIF COALESCE((_res->>'refunded')::boolean, false) THEN
        _refunded := _refunded + 1;
      ELSE
        _skipped := _skipped + 1;
      END IF;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'skipped_busy', false,
    'scanned', _scanned,
    'recovered_completed', _recovered,
    'refunded', _refunded,
    'skipped', _skipped
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.reconcile_stale_scan_jobs(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_stale_scan_jobs(integer, integer) TO service_role;

-- Rollout & client-bypass hardening on legacy RPCs:
-- After Worker v34 is deployed & active and migration 0021 lands:
-- 1) Retire authenticated client access to untracked legacy debit helpers.
REVOKE ALL ON FUNCTION public.deduct_scan_credits(integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deduct_scan_credits(integer, text) TO service_role;

REVOKE ALL ON FUNCTION public.spend_purchased_portion(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.spend_purchased_portion(uuid, integer) TO service_role;

-- 2) Harden finish_scan_job so it can never overwrite a completed ('done') job
--    with error/queued, mark 'done' without an owned trade, or mark 'done' after refund.
CREATE OR REPLACE FUNCTION public.finish_scan_job(
  _job_id uuid,
  _status text,
  _result jsonb,
  _trade_id uuid,
  _error_code text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _is_svc boolean := COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role';
BEGIN
  IF NOT _is_svc AND _uid IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;
  IF _status NOT IN ('done', 'error', 'queued') THEN
    RAISE EXCEPTION 'invalid_status';
  END IF;
  IF _status = 'done' THEN
    IF _trade_id IS NULL THEN
      RAISE EXCEPTION 'missing_trade_id';
    END IF;
    IF NOT _is_svc AND NOT EXISTS (
      SELECT 1 FROM public.trades t WHERE t.id = _trade_id AND t.user_id = _uid
    ) THEN
      RAISE EXCEPTION 'invalid_trade_owner';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.scan_credit_charges sc
      WHERE sc.scan_job_id = _job_id AND sc.debit_status = 'refunded'
    ) THEN
      RAISE EXCEPTION 'job_already_refunded';
    END IF;
  END IF;

  UPDATE public.scan_jobs
    SET status = _status,
        result = COALESCE(_result, result),
        trade_id = COALESCE(_trade_id, trade_id),
        error_code = _error_code,
        finished_at = CASE WHEN _status = 'queued' THEN NULL ELSE now() END,
        started_at = CASE WHEN _status = 'queued' THEN NULL ELSE started_at END
    WHERE id = _job_id
      AND (_is_svc OR user_id = _uid)
      AND status <> 'done';
END;
$function$;

REVOKE ALL ON FUNCTION public.finish_scan_job(uuid, text, jsonb, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finish_scan_job(uuid, text, jsonb, uuid, text) TO authenticated, service_role;
