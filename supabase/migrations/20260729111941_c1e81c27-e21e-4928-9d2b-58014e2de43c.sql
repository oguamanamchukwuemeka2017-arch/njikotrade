
-- Revert to security_invoker view (satisfies linter)
DROP VIEW IF EXISTS public.profiles_public;
CREATE VIEW public.profiles_public
WITH (security_invoker = on) AS
SELECT
  id, handle, display_name, avatar_url,
  followers_count, following_count,
  settled_trades, win_rate, roi, max_drawdown,
  created_at
FROM public.profiles;
GRANT SELECT ON public.profiles_public TO anon, authenticated;

-- Permissive SELECT so view queries succeed for anyone.
-- Column grants below decide what columns are visible.
DROP POLICY IF EXISTS "profiles read own full row" ON public.profiles;
DROP POLICY IF EXISTS "profiles read public columns" ON public.profiles;
CREATE POLICY "profiles read public columns"
  ON public.profiles FOR SELECT
  TO anon, authenticated
  USING (true);

-- Reset grants: only safe columns for anon+authenticated on base table.
-- Credits/cash are NOT granted → PostgREST rejects any query that selects them.
REVOKE SELECT ON public.profiles FROM anon, authenticated;
GRANT SELECT (
  id, handle, display_name, avatar_url,
  followers_count, following_count,
  settled_trades, win_rate, roi, max_drawdown,
  created_at
) ON public.profiles TO anon, authenticated;

-- Own full profile (including credits/cash) via SECURITY DEFINER RPC
CREATE OR REPLACE FUNCTION public.get_my_profile()
RETURNS SETOF public.profiles
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT * FROM public.profiles WHERE id = auth.uid();
$$;
REVOKE EXECUTE ON FUNCTION public.get_my_profile() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_profile() TO authenticated;
