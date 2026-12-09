CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  base_handle TEXT;
  final_handle TEXT;
  suffix INT := 0;
BEGIN
  base_handle := lower(regexp_replace(
    COALESCE(NEW.raw_user_meta_data->>'handle',
             NEW.raw_user_meta_data->>'display_name',
             split_part(NEW.email, '@', 1),
             'trader'),
    '[^a-z0-9_]', '', 'g'));
  IF base_handle = '' OR base_handle IS NULL THEN base_handle := 'trader'; END IF;
  final_handle := base_handle;
  WHILE EXISTS(SELECT 1 FROM public.profiles WHERE handle = final_handle) LOOP
    suffix := suffix + 1;
    final_handle := base_handle || suffix::text;
  END LOOP;

  INSERT INTO public.profiles (id, handle, display_name, avatar_url, credits, signup_bonus_claimed,
                               free_scans_remaining, free_scans_expires_at)
  VALUES (
    NEW.id,
    final_handle,
    COALESCE(NEW.raw_user_meta_data->>'display_name', NEW.raw_user_meta_data->>'full_name'),
    NEW.raw_user_meta_data->>'avatar_url',
    0,
    false,
    3,
    now() + interval '24 hours'
  );

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_reset_free_scans(_user_id uuid, _count integer DEFAULT 3)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _rem integer;
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'not_authorized'; END IF;
  IF _count IS NULL OR _count < 0 OR _count > 100 THEN RAISE EXCEPTION 'invalid_count'; END IF;

  UPDATE public.profiles
    SET free_scans_remaining = _count,
        free_scans_expires_at = now() + interval '24 hours',
        onboarding_ad_scans_used = 0,
        onboarding_ad_scans_allowed = greatest(onboarding_ad_scans_allowed, _count)
    WHERE id = _user_id
    RETURNING free_scans_remaining INTO _rem;
  IF _rem IS NULL THEN RAISE EXCEPTION 'user_not_found'; END IF;
  RETURN _rem;
END;
$function$;