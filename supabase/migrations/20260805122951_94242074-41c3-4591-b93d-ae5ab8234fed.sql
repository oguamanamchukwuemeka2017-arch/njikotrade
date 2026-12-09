CREATE OR REPLACE FUNCTION public.recompute_creator_stats(_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _settled int;
  _wins int;
  _streak int := 0;
  _rec record;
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

  UPDATE public.profiles
  SET settled_trades = COALESCE(_settled, 0),
      win_rate = CASE WHEN COALESCE(_settled, 0) > 0
                      THEN round((_wins::numeric * 100) / _settled, 1)
                      ELSE 0 END,
      win_streak = _streak
  WHERE id = _user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.recompute_creator_stats(uuid) FROM PUBLIC, anon, authenticated;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT DISTINCT user_id FROM public.trades WHERE settled_at IS NOT NULL LOOP
    PERFORM public.recompute_creator_stats(r.user_id);
  END LOOP;
END $$;