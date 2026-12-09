CREATE OR REPLACE FUNCTION public.activate_subscription(_user_id uuid, _plan text, _daily integer, _days integer, _ref text, _naira integer)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _yearly boolean := _plan ILIKE 'Yearly%';
BEGIN
  INSERT INTO public.credit_transactions (user_id, type, amount, description, reference, credit_source_type)
  VALUES (_user_id, 'subscription', _daily, _plan || ' subscription ₦' || _naira::text, _ref, 'purchased');
  -- Unused plan credits never carry over: each new billing cycle replaces them.
  UPDATE public.profiles SET
    subscription_plan = _plan,
    subscription_daily_credits = _daily,
    subscription_credits = _daily,
    subscription_next_refill_at = CASE WHEN _yearly THEN now() + interval '30 days' ELSE NULL END,
    subscription_expires_at = GREATEST(COALESCE(subscription_expires_at, now()), now()) + make_interval(days => _days)
  WHERE id = _user_id;
END $function$;