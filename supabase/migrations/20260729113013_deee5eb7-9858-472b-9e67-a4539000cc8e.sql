ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS account_type text NOT NULL DEFAULT 'personal',
  ADD COLUMN IF NOT EXISTS prop_firm_stage text,
  ADD COLUMN IF NOT EXISTS account_size numeric,
  ADD COLUMN IF NOT EXISTS risk_per_trade_pct numeric,
  ADD COLUMN IF NOT EXISTS timezone text;

ALTER TABLE public.trades
  ADD COLUMN IF NOT EXISTS gates jsonb,
  ADD COLUMN IF NOT EXISTS gates_passed integer,
  ADD COLUMN IF NOT EXISTS invalidation_triggered boolean,
  ADD COLUMN IF NOT EXISTS invalidation_reason text,
  ADD COLUMN IF NOT EXISTS confidence_pct numeric,
  ADD COLUMN IF NOT EXISTS trade_bias text,
  ADD COLUMN IF NOT EXISTS risk_reward_ratio numeric,
  ADD COLUMN IF NOT EXISTS risk_assessment text,
  ADD COLUMN IF NOT EXISTS prop_firm_notes text,
  ADD COLUMN IF NOT EXISTS overall_rationale text,
  ADD COLUMN IF NOT EXISTS flags jsonb,
  ADD COLUMN IF NOT EXISTS image_url text;

CREATE OR REPLACE FUNCTION public.deduct_scan_credits(_amount integer, _description text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
  _bal int;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF _amount IS NULL OR _amount <= 0 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  UPDATE public.profiles SET credits = credits - _amount
    WHERE id = _uid AND credits >= _amount
    RETURNING credits INTO _bal;
  IF _bal IS NULL THEN RAISE EXCEPTION 'insufficient_credits'; END IF;
  INSERT INTO public.credit_transactions (user_id, type, amount, description)
    VALUES (_uid, 'scan', -_amount, COALESCE(_description, 'AI trade scan'));
  RETURN _bal;
END;
$$;

CREATE OR REPLACE FUNCTION public.refund_scan_credits(_amount integer, _description text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
  _bal int;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF _amount IS NULL OR _amount <= 0 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  UPDATE public.profiles SET credits = credits + _amount WHERE id = _uid
    RETURNING credits INTO _bal;
  INSERT INTO public.credit_transactions (user_id, type, amount, description)
    VALUES (_uid, 'refund', _amount, COALESCE(_description, 'Scan refund'));
  RETURN _bal;
END;
$$;

REVOKE ALL ON FUNCTION public.deduct_scan_credits(integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.refund_scan_credits(integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.deduct_scan_credits(integer, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.refund_scan_credits(integer, text) TO authenticated;