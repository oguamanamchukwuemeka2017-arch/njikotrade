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
    count(*) FILTER (WHERE status IN ('WIN','LOSS','BE')),
    count(*) FILTER (WHERE status = 'WIN' AND settlement_verified)
  INTO _settled, _wins
  FROM public.trades
  WHERE user_id = _user_id AND settled_at IS NOT NULL;

  FOR _rec IN
    SELECT status FROM public.trades
    WHERE user_id = _user_id AND settled_at IS NOT NULL AND status IN ('WIN','LOSS')
    ORDER BY settled_at DESC
  LOOP
    IF _rec.status = 'WIN' THEN _streak := _streak + 1; ELSE EXIT; END IF;
  END LOOP;

  SELECT COALESCE(risk_per_trade_pct, 1) INTO _risk FROM public.profiles WHERE id = _user_id;
  IF _risk IS NULL OR _risk <= 0 THEN _risk := 1; END IF;

  -- Equity curve in % of account, one point per settled trade (chronological).
  FOR _rec IN
    SELECT status, risk_reward_ratio
    FROM public.trades
    WHERE user_id = _user_id AND settled_at IS NOT NULL
      AND status IN ('WIN','LOSS','BE')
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

DO $$
DECLARE _u uuid;
BEGIN
  FOR _u IN SELECT DISTINCT user_id FROM public.trades WHERE settled_at IS NOT NULL LOOP
    PERFORM public.recompute_creator_stats(_u);
  END LOOP;
END $$;