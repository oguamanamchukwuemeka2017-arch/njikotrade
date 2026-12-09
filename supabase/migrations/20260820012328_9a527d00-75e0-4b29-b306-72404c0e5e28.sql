ALTER TABLE public.trades
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'ai',
  ADD COLUMN IF NOT EXISTS manual_note text;

ALTER TABLE public.trades
  ADD CONSTRAINT trades_source_check CHECK (source IN ('ai','manual'));

CREATE INDEX IF NOT EXISTS trades_source_idx ON public.trades (source) WHERE source = 'manual';