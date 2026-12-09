-- 1. Profiles: replace overly-broad public SELECT with owner + admin, and expose a safe public view
DROP POLICY IF EXISTS "profiles read public columns" ON public.profiles;

CREATE POLICY "profiles read own"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (id = auth.uid());

CREATE POLICY "profiles admin read all"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

REVOKE SELECT ON public.profiles FROM anon;

-- Public-safe projection. Definer-view semantics (default) so it bypasses base RLS,
-- but only non-sensitive columns are exposed.
DROP VIEW IF EXISTS public.profiles_public;
CREATE VIEW public.profiles_public AS
  SELECT id, handle, display_name, avatar_url,
         followers_count, following_count,
         win_rate, roi, max_drawdown, settled_trades,
         created_at
  FROM public.profiles;

GRANT SELECT ON public.profiles_public TO anon, authenticated;

-- 2. admin_pins: add explicit restrictive policy so state is documented (still fail-closed)
CREATE POLICY "admin_pins no direct client access"
  ON public.admin_pins
  AS RESTRICTIVE
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

-- 3. Lock down SECURITY DEFINER functions: remove default public execute, grant only where needed
-- Trigger-only functions: no caller execute needed
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.handle_follow_change() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.update_updated_at_column() FROM PUBLIC, anon, authenticated;

-- Called only by trusted server code via service_role
REVOKE EXECUTE ON FUNCTION public.credit_topup(uuid, integer, text, integer) FROM PUBLIC, anon, authenticated;

-- Used inside RLS policies; authenticated needs execute
REVOKE EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO authenticated;

-- Authenticated-user callable (functions enforce their own auth/role checks internally)
REVOKE EXECUTE ON FUNCTION public.get_my_profile() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_profile() TO authenticated;

REVOKE EXECUTE ON FUNCTION public.unlock_trade(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.unlock_trade(uuid) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.deduct_scan_credits(integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.deduct_scan_credits(integer, text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.refund_scan_credits(integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refund_scan_credits(integer, text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.has_admin_pin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_admin_pin() TO authenticated;

REVOKE EXECUTE ON FUNCTION public.set_admin_pin(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_admin_pin(text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.verify_admin_pin(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_admin_pin(text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.admin_list_users(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_users(text, integer) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.grant_admin_role(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grant_admin_role(uuid) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.set_trade_status(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_trade_status(uuid, text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.adjust_credits(uuid, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.adjust_credits(uuid, integer, text) TO authenticated;