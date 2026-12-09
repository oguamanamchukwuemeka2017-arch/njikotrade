ALTER TABLE public.trades
  ADD COLUMN IF NOT EXISTS trigger_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS trigger_proof_path text,
  ADD COLUMN IF NOT EXISTS trigger_note text,
  ADD COLUMN IF NOT EXISTS triggered_at timestamp with time zone;