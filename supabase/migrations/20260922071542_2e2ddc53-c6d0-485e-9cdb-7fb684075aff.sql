DROP VIEW public.profiles_public;
CREATE VIEW public.profiles_public
WITH (security_invoker = true) AS
 SELECT id,
    handle,
    display_name,
    avatar_url,
    followers_count,
    following_count,
    win_rate,
    roi,
    max_drawdown,
    settled_trades,
    unresolved_trades,
    created_at
   FROM public.profiles;

GRANT SELECT ON public.profiles_public TO anon, authenticated;
GRANT ALL ON public.profiles_public TO service_role;