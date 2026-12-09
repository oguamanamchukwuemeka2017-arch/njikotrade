ALTER TABLE public.trades
  ADD COLUMN IF NOT EXISTS settled_at timestamptz,
  ADD COLUMN IF NOT EXISTS settlement_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS settlement_proof_path text,
  ADD COLUMN IF NOT EXISTS settlement_note text;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS win_streak integer NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS trades_user_settled_idx ON public.trades (user_id, settled_at DESC);

CREATE OR REPLACE FUNCTION public.recompute_creator_stats(_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  _settled int;
  _wins int;
  _losses int;
  _streak int := 0;
  _rec record;
BEGIN
  SELECT
    count(*) FILTER (WHERE status IN ('WIN','LOSS','BE')),
    count(*) FILTER (WHERE status = 'WIN' AND settlement_verified),
    count(*) FILTER (WHERE status = 'LOSS')
  INTO _settled, _wins, _losses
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
      win_rate = CASE WHEN COALESCE(_wins, 0) + COALESCE(_losses, 0) > 0
                      THEN round((_wins::numeric * 100) / (_wins + _losses), 1)
                      ELSE 0 END,
      win_streak = _streak
  WHERE id = _user_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.settle_trade(
  _trade_id uuid,
  _result text,
  _verified boolean DEFAULT false,
  _proof_path text DEFAULT NULL,
  _note text DEFAULT NULL
)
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
      settlement_proof_path = _proof_path,
      settlement_note = _note
  WHERE id = _trade_id;

  PERFORM public.recompute_creator_stats(_uid);
END;
$$;

REVOKE ALL ON FUNCTION public.recompute_creator_stats(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.settle_trade(uuid, text, boolean, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.settle_trade(uuid, text, boolean, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.set_trade_status(_trade_id uuid, _status text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF _status NOT IN ('PENDING','WIN','LOSS','BE','VOID','OPEN') THEN RAISE EXCEPTION 'invalid_status'; END IF;
  UPDATE public.trades SET status = _status WHERE id = _trade_id;
END; $$;