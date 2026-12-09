-- Public leaderboard/search read only safe columns through the view, not the full profiles table.
ALTER VIEW public.profiles_public SET (security_invoker = false);
GRANT SELECT ON public.profiles_public TO anon, authenticated;
DROP POLICY IF EXISTS "profiles public ranking read" ON public.profiles;

-- Singleton config tables: only the single settings row is readable.
DROP POLICY IF EXISTS "monetization settings readable" ON public.monetization_settings;
CREATE POLICY "monetization settings readable" ON public.monetization_settings
  FOR SELECT TO anon, authenticated USING (id = true);

DROP POLICY IF EXISTS "platform_settings public read" ON public.platform_settings;
DROP POLICY IF EXISTS "platform_settings read all authenticated" ON public.platform_settings;
CREATE POLICY "platform_settings singleton read" ON public.platform_settings
  FOR SELECT TO anon, authenticated USING (id = true);