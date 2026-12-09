ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS creator_access_granted boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS payout_approved boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS purchased_credits integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS creator_earnings_ngn integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS unresolved_trades integer NOT NULL DEFAULT 0;

ALTER TABLE public.platform_settings
  ADD COLUMN IF NOT EXISTS resolution_deadline_hours integer NOT NULL DEFAULT 24;

ALTER TABLE public.trade_unlocks
  ADD COLUMN IF NOT EXISTS purchased_cost integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS credit_source_type text NOT NULL DEFAULT 'free';

ALTER TABLE public.credit_transactions
  ADD COLUMN IF NOT EXISTS credit_source_type text;

ALTER TABLE public.trades
  ADD COLUMN IF NOT EXISTS entry_window_minutes integer,
  ADD COLUMN IF NOT EXISTS resolution_deadline_at timestamptz,
  ADD COLUMN IF NOT EXISTS unresolved boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS unresolved_at timestamptz;

CREATE TABLE IF NOT EXISTS public.creator_payouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  amount_ngn integer NOT NULL,
  payout_details text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  admin_note text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.creator_payouts TO authenticated;
GRANT ALL ON public.creator_payouts TO service_role;
ALTER TABLE public.creator_payouts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "own payouts readable" ON public.creator_payouts;
CREATE POLICY "own payouts readable" ON public.creator_payouts
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.has_role(auth.uid(), 'admin'));

CREATE INDEX IF NOT EXISTS creator_payouts_status_idx ON public.creator_payouts (status, requested_at DESC);

CREATE OR REPLACE FUNCTION public.spend_purchased_portion(_user_id uuid, _amount integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _credits int;
  _purchased int;
  _free int;
  _used int;
BEGIN
  SELECT credits, purchased_credits INTO _credits, _purchased FROM public.profiles WHERE id = _user_id;
  IF _credits IS NULL THEN RETURN 0; END IF;
  _free := GREATEST((_credits + _amount) - COALESCE(_purchased, 0), 0);
  _used := GREATEST(_amount - _free, 0);
  IF _used > 0 THEN
    UPDATE public.profiles SET purchased_credits = GREATEST(COALESCE(purchased_credits, 0) - _used, 0)
    WHERE id = _user_id;
  END IF;
  RETURN _used;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.spend_purchased_portion(uuid, integer) FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.credit_topup(_user_id uuid, _amount integer, _ref text, _naira integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  INSERT INTO public.credit_transactions (user_id, type, amount, description, reference, credit_source_type)
  VALUES (_user_id, 'topup', _amount, 'Korapay top-up ₦' || _naira::text, _ref, 'purchased');
  UPDATE public.profiles
    SET credits = credits + _amount,
        purchased_credits = COALESCE(purchased_credits, 0) + _amount
  WHERE id = _user_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.deduct_scan_credits(_amount integer, _description text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _uid uuid := auth.uid();
  _bal int;
  _used int;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF _amount IS NULL OR _amount <= 0 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  UPDATE public.profiles
    SET credits = credits - _amount,
        referral_credits = GREATEST(referral_credits - _amount, 0)
    WHERE id = _uid AND credits >= _amount
    RETURNING credits INTO _bal;
  IF _bal IS NULL THEN RAISE EXCEPTION 'insufficient_credits'; END IF;
  _used := public.spend_purchased_portion(_uid, _amount);
  INSERT INTO public.credit_transactions (user_id, type, amount, description, credit_source_type)
    VALUES (_uid, 'scan', -_amount, COALESCE(_description, 'AI trade scan'),
            CASE WHEN _used >= _amount THEN 'purchased' WHEN _used > 0 THEN 'mixed' ELSE 'free' END);
  RETURN _bal;
END;
$$;

CREATE OR REPLACE FUNCTION public.unlock_trade(_trade_id uuid)
RETURNS TABLE(new_balance integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _uid uuid := auth.uid();
  _cost int;
  _owner uuid;
  _bal int;
  _share int;
  _payout int;
  _used int;
  _src text;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;

  SELECT unlock_cost, user_id INTO _cost, _owner FROM public.trades
    WHERE id = _trade_id AND shared = true;
  IF _cost IS NULL THEN RAISE EXCEPTION 'trade_not_found'; END IF;
  IF _owner = _uid THEN RAISE EXCEPTION 'cannot_unlock_own_trade'; END IF;

  IF EXISTS(SELECT 1 FROM public.trade_unlocks WHERE user_id = _uid AND trade_id = _trade_id) THEN
    SELECT credits INTO _bal FROM public.profiles WHERE id = _uid;
    RETURN QUERY SELECT _bal; RETURN;
  END IF;

  SELECT creator_revenue_share_pct INTO _share FROM public.platform_settings WHERE id = true;
  IF _share IS NULL THEN _share := 60; END IF;

  UPDATE public.profiles SET credits = credits - _cost
    WHERE id = _uid AND credits >= _cost
    RETURNING credits INTO _bal;
  IF _bal IS NULL THEN RAISE EXCEPTION 'insufficient_credits'; END IF;

  _used := public.spend_purchased_portion(_uid, _cost);
  _src := CASE WHEN _used >= _cost THEN 'purchased' WHEN _used > 0 THEN 'mixed' ELSE 'free' END;
  _payout := (_used * _share) / 100;

  INSERT INTO public.trade_unlocks (user_id, trade_id, cost, purchased_cost, credit_source_type)
    VALUES (_uid, _trade_id, _cost, _used, _src);
  INSERT INTO public.credit_transactions (user_id, type, amount, description, reference, credit_source_type)
    VALUES (_uid, 'unlock', -_cost, 'Unlocked trade setup', _trade_id::text, _src);

  IF _payout > 0 THEN
    UPDATE public.profiles
      SET credits = credits + _payout,
          cash_ngn = cash_ngn + (_payout * 4),
          creator_earnings_ngn = COALESCE(creator_earnings_ngn, 0) + (_payout * 4)
    WHERE id = _owner;
    INSERT INTO public.credit_transactions (user_id, type, amount, description, reference, credit_source_type)
      VALUES (_owner, 'creator_reward', _payout, 'Trade unlock reward (' || _share::text || '%)', _trade_id::text, 'purchased');
  END IF;

  RETURN QUERY SELECT _bal;
END;
$$;

CREATE OR REPLACE FUNCTION public.flag_unresolved_trades()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _n int := 0;
BEGIN
  WITH flagged AS (
    UPDATE public.trades
      SET unresolved = true, unresolved_at = now()
    WHERE settled_at IS NULL
      AND unresolved = false
      AND resolution_deadline_at IS NOT NULL
      AND resolution_deadline_at < now()
    RETURNING user_id
  )
  SELECT count(*) INTO _n FROM flagged;

  UPDATE public.profiles p
    SET unresolved_trades = COALESCE((
      SELECT count(*) FROM public.trades t
      WHERE t.user_id = p.id AND t.unresolved AND t.settled_at IS NULL
    ), 0);
  RETURN _n;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.flag_unresolved_trades() FROM anon;

CREATE OR REPLACE FUNCTION public.settle_trade(_trade_id uuid, _result text, _verified boolean DEFAULT false, _proof_path text DEFAULT NULL::text, _note text DEFAULT NULL::text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _uid uuid := auth.uid();
  _owner uuid;
  _settled timestamptz;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF _result NOT IN ('WIN','LOSS','BE','VOID') THEN RAISE EXCEPTION 'invalid_result'; END IF;

  SELECT user_id, settled_at INTO _owner, _settled FROM public.trades WHERE id = _trade_id;
  IF _owner IS NULL THEN RAISE EXCEPTION 'trade_not_found'; END IF;
  IF _owner <> _uid THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF _settled IS NOT NULL THEN RAISE EXCEPTION 'already_settled'; END IF;
  IF _result = 'WIN' AND NOT COALESCE(_verified, false) THEN RAISE EXCEPTION 'win_requires_verification'; END IF;

  UPDATE public.trades
  SET status = _result,
      settled_at = now(),
      settlement_verified = COALESCE(_verified, false),
      verification_method = CASE WHEN COALESCE(_verified, false) THEN 'screenshot' ELSE 'self_reported' END,
      settlement_proof_path = _proof_path,
      settlement_note = _note,
      unresolved = false
  WHERE id = _trade_id;

  UPDATE public.profiles p
    SET unresolved_trades = COALESCE((
      SELECT count(*) FROM public.trades t
      WHERE t.user_id = p.id AND t.unresolved AND t.settled_at IS NULL
    ), 0)
  WHERE p.id = _uid;

  PERFORM public.recompute_creator_stats(_uid);
END;
$$;

CREATE OR REPLACE FUNCTION public.request_payout(_amount_ngn integer, _details text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _uid uuid := auth.uid();
  _approved boolean;
  _cash int;
  _id uuid;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF _amount_ngn IS NULL OR _amount_ngn < 1000 THEN RAISE EXCEPTION 'minimum_payout_1000'; END IF;
  IF _details IS NULL OR length(btrim(_details)) < 6 THEN RAISE EXCEPTION 'payout_details_required'; END IF;

  SELECT payout_approved, cash_ngn INTO _approved, _cash FROM public.profiles WHERE id = _uid;
  IF NOT COALESCE(_approved, false) THEN RAISE EXCEPTION 'payouts_not_enabled'; END IF;
  IF COALESCE(_cash, 0) < _amount_ngn THEN RAISE EXCEPTION 'insufficient_balance'; END IF;
  IF EXISTS(SELECT 1 FROM public.creator_payouts WHERE user_id = _uid AND status = 'pending') THEN
    RAISE EXCEPTION 'payout_already_pending';
  END IF;

  UPDATE public.profiles SET cash_ngn = cash_ngn - _amount_ngn WHERE id = _uid;
  INSERT INTO public.creator_payouts (user_id, amount_ngn, payout_details)
    VALUES (_uid, _amount_ngn, btrim(_details))
  RETURNING id INTO _id;
  RETURN _id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.request_payout(integer, text) FROM anon;

CREATE OR REPLACE FUNCTION public.admin_list_payouts(_status text DEFAULT NULL::text)
RETURNS TABLE(id uuid, user_id uuid, handle text, display_name text, amount_ngn integer, payout_details text, status text, admin_note text, requested_at timestamptz, paid_at timestamptz)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  RETURN QUERY
    SELECT cp.id, cp.user_id, p.handle, p.display_name, cp.amount_ngn, cp.payout_details,
           cp.status, cp.admin_note, cp.requested_at, cp.paid_at
    FROM public.creator_payouts cp
    JOIN public.profiles p ON p.id = cp.user_id
    WHERE _status IS NULL OR _status = '' OR cp.status = _status
    ORDER BY cp.requested_at DESC
    LIMIT 100;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.admin_list_payouts(text) FROM anon;

CREATE OR REPLACE FUNCTION public.admin_resolve_payout(_payout_id uuid, _status text, _note text DEFAULT NULL::text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _row public.creator_payouts;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF _status NOT IN ('paid','rejected') THEN RAISE EXCEPTION 'invalid_status'; END IF;

  SELECT * INTO _row FROM public.creator_payouts WHERE id = _payout_id;
  IF _row.id IS NULL THEN RAISE EXCEPTION 'payout_not_found'; END IF;
  IF _row.status <> 'pending' THEN RAISE EXCEPTION 'already_resolved'; END IF;

  UPDATE public.creator_payouts
    SET status = _status, admin_note = _note,
        paid_at = CASE WHEN _status = 'paid' THEN now() ELSE NULL END
  WHERE id = _payout_id;

  IF _status = 'rejected' THEN
    UPDATE public.profiles SET cash_ngn = cash_ngn + _row.amount_ngn WHERE id = _row.user_id;
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.admin_resolve_payout(uuid, text, text) FROM anon;

CREATE OR REPLACE FUNCTION public.admin_set_creator_flags(_user_id uuid, _creator_access boolean DEFAULT NULL::boolean, _payout_approved boolean DEFAULT NULL::boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  UPDATE public.profiles
    SET creator_access_granted = COALESCE(_creator_access, creator_access_granted),
        payout_approved = COALESCE(_payout_approved, payout_approved)
  WHERE id = _user_id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.admin_set_creator_flags(uuid, boolean, boolean) FROM anon;
REVOKE EXECUTE ON FUNCTION public.admin_list_unresolved_trades() FROM anon;
REVOKE EXECUTE ON FUNCTION public.admin_list_users(text, integer) FROM anon;