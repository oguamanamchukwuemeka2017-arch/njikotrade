ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS subscription_credits integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS subscription_plan text,
  ADD COLUMN IF NOT EXISTS subscription_daily_credits integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS subscription_expires_at timestamptz;

-- Users may never edit their own subscription fields directly.
CREATE OR REPLACE FUNCTION public.guard_subscription_fields()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    NEW.subscription_credits := OLD.subscription_credits;
    NEW.subscription_plan := OLD.subscription_plan;
    NEW.subscription_daily_credits := OLD.subscription_daily_credits;
    NEW.subscription_expires_at := OLD.subscription_expires_at;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS guard_subscription_fields ON public.profiles;
CREATE TRIGGER guard_subscription_fields BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_subscription_fields();

-- Activate / extend a plan after a verified payment (server only).
CREATE OR REPLACE FUNCTION public.activate_subscription(_user_id uuid, _plan text, _daily integer, _days integer, _ref text, _naira integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.credit_transactions (user_id, type, amount, description, reference, credit_source_type)
  VALUES (_user_id, 'subscription', 0, _plan || ' subscription ₦' || _naira::text, _ref, 'purchased');
  UPDATE public.profiles SET
    subscription_plan = _plan,
    subscription_daily_credits = _daily,
    subscription_credits = _daily,
    subscription_expires_at = GREATEST(COALESCE(subscription_expires_at, now()), now()) + make_interval(days => _days)
  WHERE id = _user_id;
END $$;
REVOKE ALL ON FUNCTION public.activate_subscription(uuid, text, integer, integer, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.activate_subscription(uuid, text, integer, integer, text, integer) TO service_role;

-- Midnight reset: touches ONLY subscription columns.
CREATE OR REPLACE FUNCTION public.reset_subscription_credits()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.profiles SET subscription_credits = subscription_daily_credits
    WHERE subscription_expires_at > now();
  UPDATE public.profiles SET subscription_credits = 0, subscription_daily_credits = 0, subscription_plan = NULL
    WHERE subscription_expires_at IS NOT NULL AND subscription_expires_at <= now() AND subscription_plan IS NOT NULL;
END $$;
REVOKE ALL ON FUNCTION public.reset_subscription_credits() FROM PUBLIC, anon, authenticated;

SELECT cron.unschedule('njiko-subscription-reset') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'njiko-subscription-reset');
SELECT cron.schedule('njiko-subscription-reset', '0 0 * * *', $$SELECT public.reset_subscription_credits()$$);

-- Spending: daily subscription credits are used first, then the wallet.
CREATE OR REPLACE FUNCTION public.deduct_scan_credits(_amount integer, _description text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _uid uuid := auth.uid();
  _bal int; _sub int; _from_sub int; _rest int; _used int := 0;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF _amount IS NULL OR _amount <= 0 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  SELECT CASE WHEN subscription_expires_at > now() THEN subscription_credits ELSE 0 END, credits
    INTO _sub, _bal FROM public.profiles WHERE id = _uid FOR UPDATE;
  _from_sub := LEAST(COALESCE(_sub, 0), _amount);
  _rest := _amount - _from_sub;
  IF COALESCE(_bal, 0) < _rest THEN RAISE EXCEPTION 'insufficient_credits'; END IF;
  IF _from_sub > 0 THEN
    UPDATE public.profiles SET subscription_credits = subscription_credits - _from_sub WHERE id = _uid;
  END IF;
  IF _rest > 0 THEN
    UPDATE public.profiles
      SET credits = credits - _rest, referral_credits = GREATEST(referral_credits - _rest, 0)
      WHERE id = _uid RETURNING credits INTO _bal;
    _used := public.spend_purchased_portion(_uid, _rest);
  END IF;
  INSERT INTO public.credit_transactions (user_id, type, amount, description, credit_source_type)
    VALUES (_uid, 'scan', -_amount, COALESCE(_description, 'AI trade scan'),
      CASE WHEN _from_sub >= _amount THEN 'subscription' WHEN _used >= _amount THEN 'purchased' WHEN _used > 0 THEN 'mixed' ELSE 'free' END);
  RETURN _bal;
END $$;

CREATE OR REPLACE FUNCTION public.unlock_trade(_trade_id uuid)
RETURNS TABLE(new_balance integer) LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  _uid uuid := auth.uid();
  _cost int; _owner uuid; _bal int; _share int; _payout int; _used int := 0; _src text; _eligible boolean;
  _sub int; _from_sub int; _rest int;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  SELECT unlock_cost, user_id INTO _cost, _owner FROM public.trades WHERE id = _trade_id AND shared = true;
  IF _cost IS NULL THEN RAISE EXCEPTION 'trade_not_found'; END IF;
  IF _owner = _uid THEN RAISE EXCEPTION 'cannot_unlock_own_trade'; END IF;
  IF EXISTS(SELECT 1 FROM public.trade_unlocks WHERE user_id = _uid AND trade_id = _trade_id) THEN
    SELECT credits INTO _bal FROM public.profiles WHERE id = _uid;
    RETURN QUERY SELECT _bal; RETURN;
  END IF;
  SELECT creator_revenue_share_pct INTO _share FROM public.platform_settings WHERE id = true;
  IF _share IS NULL THEN _share := 60; END IF;

  SELECT CASE WHEN subscription_expires_at > now() THEN subscription_credits ELSE 0 END, credits
    INTO _sub, _bal FROM public.profiles WHERE id = _uid FOR UPDATE;
  _from_sub := LEAST(COALESCE(_sub, 0), _cost);
  _rest := _cost - _from_sub;
  IF COALESCE(_bal, 0) < _rest THEN RAISE EXCEPTION 'insufficient_credits'; END IF;
  IF _from_sub > 0 THEN
    UPDATE public.profiles SET subscription_credits = subscription_credits - _from_sub WHERE id = _uid;
  END IF;
  IF _rest > 0 THEN
    UPDATE public.profiles SET credits = credits - _rest WHERE id = _uid RETURNING credits INTO _bal;
    _used := public.spend_purchased_portion(_uid, _rest);
  END IF;
  _src := CASE WHEN _from_sub >= _cost THEN 'subscription' WHEN _used >= _cost THEN 'purchased' WHEN _used > 0 THEN 'mixed' ELSE 'free' END;

  SELECT (creator_access_granted = true) OR (followers_count >= 500 AND settled_trades >= 30 AND win_rate >= 55)
    INTO _eligible FROM public.profiles WHERE id = _owner;
  _payout := CASE WHEN COALESCE(_eligible, false) THEN (_used * _share) / 100 ELSE 0 END;

  INSERT INTO public.trade_unlocks (user_id, trade_id, cost, purchased_cost, credit_source_type)
    VALUES (_uid, _trade_id, _cost, _used, _src);
  INSERT INTO public.credit_transactions (user_id, type, amount, description, reference, credit_source_type)
    VALUES (_uid, 'unlock', -_cost, 'Unlocked trade setup', _trade_id::text, _src);
  IF _payout > 0 THEN
    UPDATE public.profiles SET credits = credits + _payout, cash_ngn = cash_ngn + (_payout * 4),
      creator_earnings_ngn = COALESCE(creator_earnings_ngn, 0) + (_payout * 4) WHERE id = _owner;
    INSERT INTO public.credit_transactions (user_id, type, amount, description, reference, credit_source_type)
      VALUES (_owner, 'creator_reward', _payout, 'Trade unlock reward (' || _share::text || '%)', _trade_id::text, 'purchased');
  END IF;
  RETURN QUERY SELECT _bal;
END $$;