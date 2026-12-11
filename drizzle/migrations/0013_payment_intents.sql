-- Persist server-side checkout intents so delayed Korapay bank transfers
-- recover reliably across closed tabs, refreshes, missed webhooks, and devices.

CREATE TABLE IF NOT EXISTS public.payment_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference text NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  provider text NOT NULL DEFAULT 'korapay',
  kind text NOT NULL CHECK (kind IN ('subscription', 'topup', 'usd_deposit')),
  plan_id text,
  credits integer,
  amount numeric NOT NULL,
  currency text NOT NULL DEFAULT 'NGN',
  checkout_url text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirming', 'confirmed', 'failed', 'expired')),
  provider_status text,
  attempt_count integer NOT NULL DEFAULT 0,
  last_checked_at timestamptz,
  next_retry_at timestamptz,
  last_error text,
  confirmed_at timestamptz,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payment_intents_user_created_idx
  ON public.payment_intents (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS payment_intents_due_reconcile_idx
  ON public.payment_intents (next_retry_at, created_at)
  WHERE status IN ('pending', 'confirming');

ALTER TABLE public.payment_intents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users read own payment intents" ON public.payment_intents;
CREATE POLICY "Users read own payment intents"
  ON public.payment_intents
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

REVOKE ALL ON public.payment_intents FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.payment_intents
  FROM authenticated;
GRANT SELECT ON public.payment_intents TO authenticated;
GRANT ALL ON public.payment_intents TO service_role;
