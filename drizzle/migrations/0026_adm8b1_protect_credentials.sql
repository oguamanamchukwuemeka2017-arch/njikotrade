-- ADM-8B-1: Protect sensitive API keys and payment credentials from direct browser access.
-- All live payment adapters (korapay, paystack, blockbee, crypto) and gemini-key.server.ts
-- read these tables via supabaseAdmin (service_role), so revoking anon/authenticated/PUBLIC
-- direct privileges preserves all checkout, webhook, and scan operations while eliminating
-- browser exposure.

ALTER TABLE public.ai_provider_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_provider_config ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('ai_provider_config', 'payment_provider_config')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  END LOOP;
END $$;

REVOKE ALL ON TABLE public.ai_provider_config FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.payment_provider_config FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE public.ai_provider_config TO service_role;
GRANT ALL ON TABLE public.payment_provider_config TO service_role;

CREATE POLICY "ai_provider_config server only"
  ON public.ai_provider_config
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

CREATE POLICY "payment_provider_config server only"
  ON public.payment_provider_config
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);
