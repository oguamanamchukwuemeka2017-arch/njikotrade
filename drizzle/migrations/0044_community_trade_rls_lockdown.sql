-- INT-04B-1 (Stage 2B): Lock down raw `public.trades` and harden `public.trade_unlocks`
--
-- Applied immediately after the updated frontend bundle referencing `public.feed_trades_public`
-- is live at 100% traffic. Removes direct anonymous and non-owner SELECT access on `public.trades`
-- and revokes direct client mutations on `public.trade_unlocks`.

DROP POLICY IF EXISTS "trades read shared or own" ON public.trades;
DROP POLICY IF EXISTS "trades read if unlocked" ON public.trades;
DROP POLICY IF EXISTS "trades read own" ON public.trades;

CREATE POLICY "trades read own"
  ON public.trades
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

REVOKE ALL ON public.trades FROM PUBLIC, anon;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.trade_unlocks FROM PUBLIC, anon, authenticated;
