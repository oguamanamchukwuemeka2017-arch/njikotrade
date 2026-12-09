CREATE TABLE public.scan_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  trade_id uuid REFERENCES public.trades(id) ON DELETE SET NULL,
  pair text NOT NULL,
  timeframe text,
  zone_label text NOT NULL,
  note text,
  remind_at timestamptz NOT NULL DEFAULT (now() + interval '20 minutes'),
  notified_at timestamptz,
  dismissed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX scan_alerts_user_remind_idx ON public.scan_alerts (user_id, remind_at);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.scan_alerts TO authenticated;
GRANT ALL ON public.scan_alerts TO service_role;

ALTER TABLE public.scan_alerts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "alerts select own" ON public.scan_alerts FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE POLICY "alerts insert own" ON public.scan_alerts FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
CREATE POLICY "alerts update own" ON public.scan_alerts FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE POLICY "alerts delete own" ON public.scan_alerts FOR DELETE TO authenticated USING (user_id = auth.uid());

CREATE TRIGGER update_scan_alerts_updated_at BEFORE UPDATE ON public.scan_alerts
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();