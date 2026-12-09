CREATE OR REPLACE FUNCTION public.admin_delete_trades_before_today()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE _count integer;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;

  WITH doomed AS (
    SELECT id FROM public.trades WHERE created_at < date_trunc('day', now())
  ), d1 AS (
    DELETE FROM public.trade_comments WHERE trade_id IN (SELECT id FROM doomed)
  ), d2 AS (
    DELETE FROM public.trade_likes WHERE trade_id IN (SELECT id FROM doomed)
  ), d3 AS (
    DELETE FROM public.trade_unlocks WHERE trade_id IN (SELECT id FROM doomed)
  ), d4 AS (
    DELETE FROM public.notifications WHERE trade_id IN (SELECT id FROM doomed)
  ), d5 AS (
    DELETE FROM public.scan_alerts WHERE trade_id IN (SELECT id FROM doomed)
  ), d6 AS (
    UPDATE public.scan_jobs SET trade_id = NULL WHERE trade_id IN (SELECT id FROM doomed)
  ), d7 AS (
    DELETE FROM public.trades WHERE id IN (SELECT id FROM doomed) RETURNING 1
  )
  SELECT count(*) INTO _count FROM d7;

  RETURN COALESCE(_count, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_trades_before_today() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_trades_before_today() TO authenticated;