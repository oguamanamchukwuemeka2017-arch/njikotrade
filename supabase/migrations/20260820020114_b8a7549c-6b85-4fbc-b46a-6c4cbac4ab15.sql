ALTER TABLE public.trades ADD COLUMN IF NOT EXISTS unpublished_at timestamptz;

CREATE POLICY "trades read if unlocked"
ON public.trades FOR SELECT
TO authenticated
USING (EXISTS (SELECT 1 FROM public.trade_unlocks u WHERE u.trade_id = trades.id AND u.user_id = auth.uid()));

CREATE OR REPLACE FUNCTION public.unpublish_trade(_trade_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE _owner uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  SELECT user_id INTO _owner FROM public.trades WHERE id = _trade_id;
  IF _owner IS NULL THEN RAISE EXCEPTION 'trade_not_found'; END IF;
  IF _owner <> auth.uid() AND NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;

  -- Visibility only: status, settled_at, settlement_verified, verification_method
  -- and risk_reward_ratio are deliberately untouched so stats never change.
  UPDATE public.trades
    SET shared = false, unpublished_at = COALESCE(unpublished_at, now())
    WHERE id = _trade_id;
END;
$$;