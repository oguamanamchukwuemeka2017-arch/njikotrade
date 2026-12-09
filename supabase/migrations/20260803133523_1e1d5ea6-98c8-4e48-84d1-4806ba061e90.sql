CREATE TABLE public.payment_provider_config (
  provider text PRIMARY KEY,
  public_key text,
  secret_key text,
  webhook_url text,
  live boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.payment_provider_config TO authenticated;
GRANT ALL ON public.payment_provider_config TO service_role;

ALTER TABLE public.payment_provider_config ENABLE ROW LEVEL SECURITY;

CREATE POLICY "payment config admins only"
ON public.payment_provider_config
FOR ALL
TO authenticated
USING (public.has_role(auth.uid(), 'admin'::app_role))
WITH CHECK (public.has_role(auth.uid(), 'admin'::app_role));

CREATE TRIGGER update_payment_provider_config_updated_at
BEFORE UPDATE ON public.payment_provider_config
FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

INSERT INTO public.payment_provider_config (provider, webhook_url)
VALUES ('korapay', '/api/public/payments/korapay')
ON CONFLICT (provider) DO NOTHING;