CREATE OR REPLACE FUNCTION public.set_trade_status(_trade_id uuid, _status text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _owner uuid;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF _status NOT IN ('PENDING','WIN','LOSS','BE','VOID','OPEN') THEN RAISE EXCEPTION 'invalid_status'; END IF;

  UPDATE public.trades
    SET status = _status,
        settled_at = CASE WHEN _status IN ('WIN','LOSS','BE','VOID')
                          THEN COALESCE(settled_at, now()) ELSE NULL END,
        settlement_verified = CASE WHEN _status IN ('WIN','LOSS','BE','VOID')
                                   THEN settlement_verified ELSE false END,
        settlement_note = CASE WHEN _status IN ('WIN','LOSS','BE','VOID') AND settled_at IS NULL
                               THEN COALESCE(settlement_note, 'Marked by admin (self-reported)')
                               ELSE settlement_note END
    WHERE id = _trade_id
    RETURNING user_id INTO _owner;

  IF _owner IS NOT NULL THEN PERFORM public.recompute_creator_stats(_owner); END IF;
END; $function$;

-- Backfill legacy outcome-marked trades that were never recorded as settled.
UPDATE public.trades
  SET settled_at = created_at,
      settlement_note = COALESCE(settlement_note, 'Backfilled from admin status (self-reported)')
  WHERE settled_at IS NULL AND status IN ('WIN','LOSS','BE','VOID');

-- Recompute stats for every affected creator.
DO $$
DECLARE _u uuid;
BEGIN
  FOR _u IN SELECT DISTINCT user_id FROM public.trades WHERE settled_at IS NOT NULL LOOP
    PERFORM public.recompute_creator_stats(_u);
  END LOOP;
END $$;