ALTER TABLE public.platform_settings
  ADD COLUMN IF NOT EXISTS whatsapp_url text,
  ADD COLUMN IF NOT EXISTS telegram_url text,
  ADD COLUMN IF NOT EXISTS youtube_url text,
  ADD COLUMN IF NOT EXISTS instagram_url text,
  ADD COLUMN IF NOT EXISTS tiktok_url text,
  ADD COLUMN IF NOT EXISTS x_url text;

CREATE TABLE IF NOT EXISTS public.engagement_push_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  kind text NOT NULL,
  day date NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::date,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, kind, day)
);

GRANT ALL ON public.engagement_push_log TO service_role;
ALTER TABLE public.engagement_push_log ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Service role manages engagement log" ON public.engagement_push_log;
CREATE POLICY "Service role manages engagement log" ON public.engagement_push_log FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE INDEX IF NOT EXISTS idx_engagement_push_log_day ON public.engagement_push_log (day, kind);