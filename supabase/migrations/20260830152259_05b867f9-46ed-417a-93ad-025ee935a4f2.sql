GRANT SELECT ON public.platform_settings TO anon;
DROP POLICY IF EXISTS "platform_settings public read" ON public.platform_settings;
CREATE POLICY "platform_settings public read" ON public.platform_settings FOR SELECT TO anon USING (true);