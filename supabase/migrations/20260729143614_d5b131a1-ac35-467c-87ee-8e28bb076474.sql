
CREATE TABLE IF NOT EXISTS public.platform_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id = true),
  creator_revenue_share_pct integer NOT NULL DEFAULT 60 CHECK (creator_revenue_share_pct BETWEEN 0 AND 100),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT ON public.platform_settings TO authenticated;
GRANT ALL ON public.platform_settings TO service_role;

ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "platform_settings read all authenticated" ON public.platform_settings;
CREATE POLICY "platform_settings read all authenticated"
  ON public.platform_settings FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "platform_settings admin write" ON public.platform_settings;
CREATE POLICY "platform_settings admin write"
  ON public.platform_settings FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));

INSERT INTO public.platform_settings (id, creator_revenue_share_pct)
VALUES (true, 60)
ON CONFLICT (id) DO NOTHING;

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
  _payout := (_cost * _share) / 100;

  UPDATE public.profiles SET credits = credits - _cost
    WHERE id = _uid AND credits >= _cost
    RETURNING credits INTO _bal;
  IF _bal IS NULL THEN RAISE EXCEPTION 'insufficient_credits'; END IF;

  INSERT INTO public.trade_unlocks (user_id, trade_id, cost) VALUES (_uid, _trade_id, _cost);
  INSERT INTO public.credit_transactions (user_id, type, amount, description, reference)
    VALUES (_uid, 'unlock', -_cost, 'Unlocked trade setup', _trade_id::text);

  UPDATE public.profiles SET credits = credits + _payout WHERE id = _owner;
  INSERT INTO public.credit_transactions (user_id, type, amount, description, reference)
    VALUES (_owner, 'creator_reward', _payout, 'Trade unlock reward (' || _share::text || '%)', _trade_id::text);

  RETURN QUERY SELECT _bal;
END;
$function$;

REVOKE ALL ON FUNCTION public.unlock_trade(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unlock_trade(uuid) TO authenticated;
