CREATE TABLE public.ai_provider_config (
  provider text PRIMARY KEY,
  api_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE ON public.ai_provider_config TO authenticated;
GRANT ALL ON public.ai_provider_config TO service_role;
ALTER TABLE public.ai_provider_config ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins manage AI provider config" ON public.ai_provider_config
  FOR ALL TO authenticated
  USING (public.has_role(auth.uid(), 'admin'))
  WITH CHECK (public.has_role(auth.uid(), 'admin'));
CREATE TRIGGER update_ai_provider_config_updated_at BEFORE UPDATE ON public.ai_provider_config
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
INSERT INTO public.ai_provider_config (provider) VALUES ('gemini') ON CONFLICT DO NOTHING;