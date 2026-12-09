CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE OR REPLACE FUNCTION public.set_admin_pin(_pin text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _uid uuid := auth.uid();
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF NOT public.has_role(_uid, 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF _pin IS NULL OR _pin !~ '^[0-9]{6}$' THEN RAISE EXCEPTION 'invalid_pin'; END IF;

  INSERT INTO public.admin_pins (user_id, pin_hash, updated_at)
  VALUES (_uid, extensions.crypt(_pin, extensions.gen_salt('bf', 10)), now())
  ON CONFLICT (user_id) DO UPDATE
    SET pin_hash = EXCLUDED.pin_hash, updated_at = now();
END;
$function$;

CREATE OR REPLACE FUNCTION public.verify_admin_pin(_pin text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _hash text;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF NOT public.has_role(_uid, 'admin') THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF _pin IS NULL OR _pin !~ '^[0-9]{6}$' THEN RETURN false; END IF;

  SELECT pin_hash INTO _hash FROM public.admin_pins WHERE user_id = _uid;
  IF _hash IS NULL THEN RETURN false; END IF;
  RETURN extensions.crypt(_pin, _hash) = _hash;
END;
$function$;