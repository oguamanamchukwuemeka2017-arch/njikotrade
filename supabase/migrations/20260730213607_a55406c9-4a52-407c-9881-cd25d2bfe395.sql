ALTER TABLE public.trades
  ADD COLUMN IF NOT EXISTS scan_mode text NOT NULL DEFAULT 'entry',
  ADD COLUMN IF NOT EXISTS position_key text,
  ADD COLUMN IF NOT EXISTS open_position jsonb,
  ADD COLUMN IF NOT EXISTS management_action text,
  ADD COLUMN IF NOT EXISTS management_new_sl numeric,
  ADD COLUMN IF NOT EXISTS management_reasoning text,
  ADD COLUMN IF NOT EXISTS management_invalidation text,
  ADD COLUMN IF NOT EXISTS management_next_check text,
  ADD COLUMN IF NOT EXISTS detected_position jsonb;

CREATE INDEX IF NOT EXISTS trades_position_key_idx
  ON public.trades (user_id, position_key, created_at DESC)
  WHERE position_key IS NOT NULL;