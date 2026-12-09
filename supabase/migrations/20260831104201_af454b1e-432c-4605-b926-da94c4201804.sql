CREATE OR REPLACE FUNCTION public.admin_reset_free_scans(_user_id uuid, _count integer DEFAULT 3)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _new integer;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  IF _count IS NULL OR _count < 0 OR _count > 100 THEN
    RAISE EXCEPTION 'Invalid count';
  END IF;

  UPDATE public.profiles
     SET free_scans_remaining = _count,
         onboarding_ad_scans_used = 0,
         onboarding_ad_scans_allowed = GREATEST(onboarding_ad_scans_allowed, _count)
   WHERE id = _user_id
  RETURNING free_scans_remaining INTO _new;

  IF _new IS NULL THEN
    RAISE EXCEPTION 'User not found';
  END IF;

  RETURN _new;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_reset_free_scans(uuid, integer) FROM public;
GRANT EXECUTE ON FUNCTION public.admin_reset_free_scans(uuid, integer) TO authenticated;