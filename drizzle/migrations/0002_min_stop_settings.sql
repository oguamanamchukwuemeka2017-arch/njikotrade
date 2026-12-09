ALTER TABLE public.monetization_settings
  ADD COLUMN IF NOT EXISTS min_stop_xauusd numeric NOT NULL DEFAULT 6,
  ADD COLUMN IF NOT EXISTS min_stop_btcusd numeric NOT NULL DEFAULT 60;