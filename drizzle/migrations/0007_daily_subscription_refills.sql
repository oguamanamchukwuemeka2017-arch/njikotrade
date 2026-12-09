CREATE OR REPLACE FUNCTION public.activate_subscription(_user_id uuid, _plan text, _daily integer, _days integer, _ref text, _naira integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  INSERT INTO public.credit_transactions (user_id, type, amount, description, reference, credit_source_type)
  VALUES (_user_id, 'subscription', _daily, _plan || ' subscription ₦' || _naira::text, _ref, 'purchased');
  UPDATE public.profiles SET
    subscription_plan = _plan,
    subscription_daily_credits = _daily,
    subscription_credits = _daily,
    subscription_next_refill_at = (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC',
    subscription_expires_at = GREATEST(COALESCE(subscription_expires_at, now()), now()) + make_interval(days => _days)
  WHERE id = _user_id;
END $function$;

CREATE OR REPLACE FUNCTION public.reset_subscription_credits()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  UPDATE public.profiles SET
    subscription_credits = subscription_daily_credits,
    subscription_next_refill_at = (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC'
  WHERE subscription_expires_at > now()
    AND subscription_plan IN ('Weekly Pro', 'Monthly Pro', 'Yearly Pro')
    AND (subscription_next_refill_at IS NULL OR subscription_next_refill_at <= now());
  UPDATE public.profiles SET
    subscription_credits = 0,
    subscription_daily_credits = 0,
    subscription_plan = NULL,
    subscription_next_refill_at = NULL
  WHERE subscription_expires_at IS NOT NULL AND subscription_expires_at <= now() AND subscription_plan IS NOT NULL;
END $function$;