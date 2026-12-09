
-- Remove overlapping permissive policy that let authenticated read any row
DROP POLICY IF EXISTS "profiles read public via view" ON public.profiles;

-- Base table SELECT: only own row (for anon/authenticated)
-- (already have "profiles read own full row" for authenticated)
-- Anon has no direct base-table access.

-- Recreate the view as SECURITY DEFINER (security_invoker = off) so it
-- bypasses RLS and exposes only safe columns to everyone.
DROP VIEW IF EXISTS public.profiles_public;
CREATE VIEW public.profiles_public
WITH (security_invoker = off) AS
SELECT
  id, handle, display_name, avatar_url,
  followers_count, following_count,
  settled_trades, win_rate, roi, max_drawdown,
  created_at
FROM public.profiles;

GRANT SELECT ON public.profiles_public TO anon, authenticated;

-- Also revoke direct anon SELECT column grants on base table — anon
-- should only reach public data via the view.
REVOKE SELECT ON public.profiles FROM anon;
