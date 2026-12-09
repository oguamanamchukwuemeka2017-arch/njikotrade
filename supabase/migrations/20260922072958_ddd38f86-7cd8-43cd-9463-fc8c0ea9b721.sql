ALTER VIEW public.profiles_public SET (security_invoker = true);
GRANT SELECT (id, handle, display_name, avatar_url, followers_count, following_count, win_rate, roi, max_drawdown, settled_trades, unresolved_trades, created_at) ON public.profiles TO anon, authenticated;
GRANT ALL ON public.profiles TO service_role;
DROP POLICY IF EXISTS "profiles public ranking read" ON public.profiles;
CREATE POLICY "profiles public ranking read"
ON public.profiles
FOR SELECT
TO anon, authenticated
USING (true);
GRANT SELECT ON public.profiles_public TO anon, authenticated;
GRANT ALL ON public.profiles_public TO service_role;