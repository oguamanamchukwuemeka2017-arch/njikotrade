ALTER TABLE public.trades ADD COLUMN IF NOT EXISTS verification_method text;

ALTER TABLE public.trades DROP CONSTRAINT IF EXISTS trades_verification_method_check;
ALTER TABLE public.trades ADD CONSTRAINT trades_verification_method_check
  CHECK (verification_method IS NULL OR verification_method IN ('screenshot','admin_review','self_reported'));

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
                                   THEN true ELSE false END,
        verification_method = CASE WHEN _status IN ('WIN','LOSS','BE','VOID')
                                   THEN 'admin_review' ELSE NULL END,
        settlement_note = CASE WHEN _status IN ('WIN','LOSS','BE','VOID')
                               THEN COALESCE(settlement_note, 'Verified by admin review')
                               ELSE settlement_note END
    WHERE id = _trade_id
    RETURNING user_id INTO _owner;

  IF _owner IS NOT NULL THEN PERFORM public.recompute_creator_stats(_owner); END IF;
END; $function$;

CREATE OR REPLACE FUNCTION public.settle_trade(_trade_id uuid, _result text, _verified boolean DEFAULT false, _proof_path text DEFAULT NULL::text, _note text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
      settlement_note = _note
  WHERE id = _trade_id;

  PERFORM public.recompute_creator_stats(_uid);
END;
$function$;

-- Retroactive: legacy admin-marked rows become verified via admin review.
WITH updated AS (
  UPDATE public.trades
  SET settlement_verified = true,
      verification_method = 'admin_review',
      settlement_note = 'Verified by admin review (backfilled)'
  WHERE settled_at IS NOT NULL
    AND settlement_verified = false
    AND settlement_note = 'Backfilled from admin status (self-reported)'
  RETURNING user_id
)
SELECT public.recompute_creator_stats(user_id) FROM (SELECT DISTINCT user_id FROM updated) d;