ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS subscription_next_refill_at timestamptz;

CREATE OR REPLACE FUNCTION public.activate_subscription(_user_id uuid, _plan text, _daily integer, _days integer, _ref text, _naira integer)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _yearly boolean := _plan ILIKE 'Yearly%';
BEGIN
  INSERT INTO public.credit_transactions (user_id, type, amount, description, reference, credit_source_type)
  VALUES (_user_id, 'subscription', _daily, _plan || ' subscription ₦' || _naira::text, _ref, 'purchased');
  UPDATE public.profiles SET
    subscription_plan = _plan,
    subscription_daily_credits = _daily,
    subscription_credits = CASE WHEN subscription_expires_at > now() THEN subscription_credits ELSE 0 END + _daily,
    subscription_next_refill_at = CASE WHEN _yearly THEN now() + interval '30 days' ELSE NULL END,
    subscription_expires_at = GREATEST(COALESCE(subscription_expires_at, now()), now()) + make_interval(days => _days)
  WHERE id = _user_id;
END $function$;

CREATE OR REPLACE FUNCTION public.reset_subscription_credits()
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  -- Yearly plan: refill the allowance every 30 days. Weekly/Monthly are one-off grants (no refill).
  UPDATE public.profiles SET
    subscription_credits = subscription_daily_credits,
    subscription_next_refill_at = subscription_next_refill_at + interval '30 days'
  WHERE subscription_expires_at > now() AND subscription_plan ILIKE 'Yearly%'
    AND subscription_next_refill_at IS NOT NULL AND subscription_next_refill_at <= now();
  UPDATE public.profiles SET subscription_credits = 0, subscription_daily_credits = 0, subscription_plan = NULL, subscription_next_refill_at = NULL
    WHERE subscription_expires_at IS NOT NULL AND subscription_expires_at <= now() AND subscription_plan IS NOT NULL;
END $function$;

UPDATE public.profiles SET subscription_next_refill_at = now() + interval '30 days'
  WHERE subscription_plan ILIKE 'Yearly%' AND subscription_expires_at > now() AND subscription_next_refill_at IS NULL;

DO $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef('public.unlock_trade'::regproc);
  d := replace(d, '(_payout * 4)', 'round(_payout * 0.1)::int');
  EXECUTE d;
END $$;