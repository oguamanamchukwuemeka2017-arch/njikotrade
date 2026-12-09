
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS public.admin_pins (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  pin_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT ALL ON public.admin_pins TO service_role;
-- No grants to authenticated/anon: access is exclusively via SECURITY DEFINER RPCs below.

ALTER TABLE public.admin_pins ENABLE ROW LEVEL SECURITY;
-- No policies -> no direct access from clients.

CREATE OR REPLACE FUNCTION public.set_admin_pin(_pin text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF NOT public.has_role(_uid, 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF _pin IS NULL OR _pin !~ '^[0-9]{6}$' THEN RAISE EXCEPTION 'invalid_pin'; END IF;

  INSERT INTO public.admin_pins (user_id, pin_hash, updated_at)
  VALUES (_uid, crypt(_pin, gen_salt('bf', 10)), now())
  ON CONFLICT (user_id) DO UPDATE
    SET pin_hash = EXCLUDED.pin_hash, updated_at = now();
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_admin_pin(_pin text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
  _hash text;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF NOT public.has_role(_uid, 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF _pin IS NULL OR _pin !~ '^[0-9]{6}$' THEN RETURN false; END IF;

  SELECT pin_hash INTO _hash FROM public.admin_pins WHERE user_id = _uid;
  IF _hash IS NULL THEN RETURN false; END IF;
  RETURN crypt(_pin, _hash) = _hash;
END;
$$;

CREATE OR REPLACE FUNCTION public.has_admin_pin()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
BEGIN
  IF _uid IS NULL THEN RETURN false; END IF;
  RETURN EXISTS (SELECT 1 FROM public.admin_pins WHERE user_id = _uid);
END;
$$;

REVOKE ALL ON FUNCTION public.set_admin_pin(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.verify_admin_pin(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.has_admin_pin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_admin_pin(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.verify_admin_pin(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.has_admin_pin() TO authenticated;
