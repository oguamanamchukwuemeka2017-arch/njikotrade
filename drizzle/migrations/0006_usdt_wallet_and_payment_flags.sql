ALTER TABLE public.platform_settings ADD COLUMN IF NOT EXISTS usd_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE public.platform_settings ADD COLUMN IF NOT EXISTS usdt_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS wallet_usd numeric NOT NULL DEFAULT 0;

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
    NEW.wallet_usd := OLD.wallet_usd;
  END IF;
  RETURN NEW;
END $function$;

-- Credit a confirmed USDT wallet deposit (idempotent by reference).
CREATE OR REPLACE FUNCTION public.credit_usd_deposit(_user_id uuid, _usd numeric, _ref text)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  INSERT INTO public.credit_transactions (user_id, type, amount, description, reference, credit_source_type)
  VALUES (_user_id, 'usd_deposit', 0, 'USDT wallet deposit $' || round(_usd, 2)::text, _ref, 'purchased');
  UPDATE public.profiles SET wallet_usd = wallet_usd + _usd WHERE id = _user_id;
END $function$;
REVOKE ALL ON FUNCTION public.credit_usd_deposit(uuid, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_usd_deposit(uuid, numeric, text) TO service_role;
CREATE UNIQUE INDEX IF NOT EXISTS credit_transactions_usd_deposit_ref ON public.credit_transactions(reference) WHERE type = 'usd_deposit';

-- Spend wallet USD on a plan. Called only by the server after it reads the plan price from its catalogue.
CREATE OR REPLACE FUNCTION public.subscribe_from_wallet_usd(_user_id uuid, _usd numeric, _plan text, _daily integer, _days integer, _naira integer)
 RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _left numeric;
BEGIN
  UPDATE public.profiles SET wallet_usd = wallet_usd - _usd
   WHERE id = _user_id AND wallet_usd >= _usd RETURNING wallet_usd INTO _left;
  IF _left IS NULL THEN RAISE EXCEPTION 'insufficient_wallet_usd'; END IF;
  PERFORM public.activate_subscription(_user_id, _plan, _daily, _days, 'ntwallet_' || gen_random_uuid()::text, _naira);
  RETURN _left;
END $function$;
REVOKE ALL ON FUNCTION public.subscribe_from_wallet_usd(uuid, numeric, text, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.subscribe_from_wallet_usd(uuid, numeric, text, integer, integer, integer) TO service_role;

ALTER PUBLICATION supabase_realtime ADD TABLE public.platform_settings;