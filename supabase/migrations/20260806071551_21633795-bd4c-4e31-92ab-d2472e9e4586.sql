REVOKE EXECUTE ON FUNCTION public.settle_referral_for_user(uuid, integer, integer) FROM anon, authenticated, public;
GRANT EXECUTE ON FUNCTION public.settle_referral_for_user(uuid, integer, integer) TO service_role;
REVOKE EXECUTE ON FUNCTION public.attach_referral(text) FROM anon;