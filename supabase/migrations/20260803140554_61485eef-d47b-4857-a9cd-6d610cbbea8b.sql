ALTER TABLE public.payment_provider_config
  ADD COLUMN IF NOT EXISTS public_key_test text,
  ADD COLUMN IF NOT EXISTS secret_key_test text,
  ADD COLUMN IF NOT EXISTS public_key_live text,
  ADD COLUMN IF NOT EXISTS secret_key_live text;

UPDATE public.payment_provider_config
SET public_key_live = COALESCE(public_key_live, public_key),
    secret_key_live = COALESCE(secret_key_live, secret_key)
WHERE live = true;

UPDATE public.payment_provider_config
SET public_key_test = COALESCE(public_key_test, public_key),
    secret_key_test = COALESCE(secret_key_test, secret_key)
WHERE live = false;