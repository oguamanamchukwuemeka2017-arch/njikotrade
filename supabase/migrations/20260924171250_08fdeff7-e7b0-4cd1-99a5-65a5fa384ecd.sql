CREATE OR REPLACE FUNCTION public.unlock_trade(_trade_id uuid)
 RETURNS TABLE(new_balance integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _cost int;
  _owner uuid;
  _bal int;
  _share int;
  _payout int;
  _used int;
  _src text;
  _eligible boolean;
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

  -- Creator access: admin grant OR the natural bar (500 followers, 30 settled, 55% win rate)
  SELECT (creator_access_granted = true)
      OR (followers_count >= 500 AND settled_trades >= 30 AND win_rate >= 55)
    INTO _eligible FROM public.profiles WHERE id = _owner;

  _payout := CASE WHEN COALESCE(_eligible, false) THEN (_used * _share) / 100 ELSE 0 END;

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
$function$;