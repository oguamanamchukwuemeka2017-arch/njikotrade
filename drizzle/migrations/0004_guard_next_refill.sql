CREATE OR REPLACE FUNCTION public.guard_subscription_fields()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public'
AS $function$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    NEW.subscription_credits := OLD.subscription_credits;
    NEW.subscription_plan := OLD.subscription_plan;
    NEW.subscription_daily_credits := OLD.subscription_daily_credits;
    NEW.subscription_expires_at := OLD.subscription_expires_at;
    NEW.subscription_next_refill_at := OLD.subscription_next_refill_at;
  END IF;
  RETURN NEW;
END $function$;