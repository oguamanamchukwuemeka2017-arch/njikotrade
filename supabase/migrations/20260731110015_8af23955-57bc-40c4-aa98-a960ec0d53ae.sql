REVOKE ALL ON public.profiles_public FROM anon, authenticated, PUBLIC;
GRANT SELECT ON public.profiles_public TO anon, authenticated;
GRANT SELECT ON public.profiles_public TO service_role;