ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS current_balance numeric,
  ADD COLUMN IF NOT EXISTS lot_sizing_mode text NOT NULL DEFAULT 'manual';

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_lot_sizing_mode_check;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_lot_sizing_mode_check CHECK (lot_sizing_mode IN ('manual','automatic'));