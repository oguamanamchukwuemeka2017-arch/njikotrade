-- ADM-2 Proposed Security Migration (DO NOT APPLY WITHOUT EXPLICIT APPROVAL):
-- Disables client (`PUBLIC`, `anon`, `authenticated`) execution of the unsafe bulk-delete
-- function `public.admin_delete_trades_before_today()`, which deletes all historical trades
-- before today UTC (including genuine customer trades). No historical trade records are touched.

REVOKE ALL ON FUNCTION public.admin_delete_trades_before_today() FROM PUBLIC, anon, authenticated;
