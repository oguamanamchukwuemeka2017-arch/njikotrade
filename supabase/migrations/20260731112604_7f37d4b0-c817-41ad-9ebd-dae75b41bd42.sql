-- Replace caller-scoped versions with service_role-only versions taking an explicit user id.
REVOKE ALL ON FUNCTION public.refund_scan_credits(integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.restore_free_scan() FROM PUBLIC, anon, authenticated;
DROP FUNCTION IF EXISTS public.refund_scan_credits(integer, text);
DROP FUNCTION IF EXISTS public.restore_free_scan();

CREATE OR REPLACE FUNCTION public.refund_scan_credits(_user_id uuid, _amount integer, _description text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE _bal int;
BEGIN
  IF _user_id IS NULL THEN RAISE EXCEPTION 'missing_user'; END IF;
  IF _amount IS NULL OR _amount <= 0 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  UPDATE public.profiles SET credits = credits + _amount WHERE id = _user_id
    RETURNING credits INTO _bal;
  IF _bal IS NULL THEN RAISE EXCEPTION 'user_not_found'; END IF;
  INSERT INTO public.credit_transactions (user_id, type, amount, description)
    VALUES (_user_id, 'refund', _amount, COALESCE(_description, 'Scan refund'));
  RETURN _bal;
END; $function$;

CREATE OR REPLACE FUNCTION public.restore_free_scan(_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF _user_id IS NULL THEN RAISE EXCEPTION 'missing_user'; END IF;
  UPDATE public.profiles SET free_scans_remaining = free_scans_remaining + 1 WHERE id = _user_id;
END; $function$;

REVOKE ALL ON FUNCTION public.refund_scan_credits(uuid, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.restore_free_scan(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refund_scan_credits(uuid, integer, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.restore_free_scan(uuid) TO service_role;