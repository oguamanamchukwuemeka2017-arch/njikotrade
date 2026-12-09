ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS free_scans_remaining integer NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS has_seen_demo_scan boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.consume_free_scan()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
  _rem integer;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  UPDATE public.profiles SET free_scans_remaining = free_scans_remaining - 1
    WHERE id = _uid AND free_scans_remaining > 0
    RETURNING free_scans_remaining INTO _rem;
  IF _rem IS NULL THEN RETURN -1; END IF;
  INSERT INTO public.credit_transactions (user_id, type, amount, description)
    VALUES (_uid, 'free_scan', 0, 'Welcome free scan (' || _rem::text || ' left)');
  RETURN _rem;
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_free_scan()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE _uid uuid := auth.uid();
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  UPDATE public.profiles SET free_scans_remaining = free_scans_remaining + 1 WHERE id = _uid;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_demo_scan_seen()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE _uid uuid := auth.uid();
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  UPDATE public.profiles SET has_seen_demo_scan = true WHERE id = _uid;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_free_scan() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.restore_free_scan() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mark_demo_scan_seen() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.consume_free_scan() TO authenticated;
GRANT EXECUTE ON FUNCTION public.restore_free_scan() TO authenticated;
GRANT EXECUTE ON FUNCTION public.mark_demo_scan_seen() TO authenticated;