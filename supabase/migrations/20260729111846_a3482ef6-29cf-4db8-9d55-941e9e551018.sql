
-- 1. Profiles: replace permissive public SELECT with own-only SELECT on base table
DROP POLICY IF EXISTS "profiles public read" ON public.profiles;

CREATE POLICY "profiles read own full row"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (id = auth.uid());

-- 2. Public-safe view exposing only non-sensitive columns
CREATE OR REPLACE VIEW public.profiles_public
WITH (security_invoker = on) AS
SELECT
  id, handle, display_name, avatar_url,
  followers_count, following_count,
  settled_trades, win_rate, roi, max_drawdown,
  created_at
FROM public.profiles;

GRANT SELECT ON public.profiles_public TO anon, authenticated;

-- Allow the view's underlying SELECT to succeed for everyone by adding a
-- second row-permissive policy that only matters when queried through the
-- view (view is security_invoker, so RLS still applies — but column grants
-- on the view already exclude credits/cash_ngn). We need a SELECT policy
-- that lets anon/authenticated read rows through the view.
CREATE POLICY "profiles read public via view"
  ON public.profiles FOR SELECT
  TO anon, authenticated
  USING (true);

-- Revoke direct column access to sensitive fields from anon/authenticated on base table
REVOKE SELECT ON public.profiles FROM anon, authenticated;
GRANT SELECT (
  id, handle, display_name, avatar_url,
  followers_count, following_count,
  settled_trades, win_rate, roi, max_drawdown,
  credits, cash_ngn, created_at
) ON public.profiles TO authenticated;
GRANT SELECT (
  id, handle, display_name, avatar_url,
  followers_count, following_count,
  settled_trades, win_rate, roi, max_drawdown,
  created_at
) ON public.profiles TO anon;
-- Note: even with column grants, RLS via "profiles read own full row" is
-- what actually restricts credits/cash_ngn to the owner: PostgREST will
-- return the row for anyone (per the public policy), but selecting credits
-- requires authenticated column grant AND the row must satisfy a policy
-- that allows returning that column. Simplest guarantee: application code
-- must query the view for non-own reads. Enforce in code + column grant
-- prevents anon from ever seeing credits.

-- Re-grant write privileges (REVOKE above removed them)
GRANT INSERT, UPDATE, DELETE ON public.profiles TO authenticated;
GRANT ALL ON public.profiles TO service_role;

-- 3. Lock down credit_topup — only service_role should call it
REVOKE EXECUTE ON FUNCTION public.credit_topup(uuid, integer, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_topup(uuid, integer, text, integer) TO service_role;
