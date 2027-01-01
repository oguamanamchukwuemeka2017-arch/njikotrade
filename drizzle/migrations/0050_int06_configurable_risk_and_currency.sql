-- ============================================================================
-- Candidate Migration 0050 (INT-06): Configurable Risk Profile, Account Mode & Leverage
-- Isolated local candidate only — NOT applied to production without explicit approval.
-- Preserves all historical balances, trades, and Migration 0049 outcome integrity.
-- ============================================================================

-- 1. Allow 'Custom' alongside 'Safe', 'Balanced', 'Aggressive' in profiles.risk_profile
DO $$
DECLARE
  _conname text;
BEGIN
  SELECT c.conname INTO _conname
  FROM pg_constraint c
  JOIN pg_class rel ON rel.oid = c.conrelid
  JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
  WHERE nsp.nspname = 'public'
    AND rel.relname = 'profiles'
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) ILIKE '%risk_profile%';

  IF _conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.profiles DROP CONSTRAINT %I', _conname);
  END IF;
END $$;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_risk_profile_check
  CHECK (risk_profile IN ('Safe', 'Balanced', 'Aggressive', 'Custom'));

-- 2. Validate supported account_currency codes cleanly while preserving existing rows
DO $$
DECLARE
  _conname text;
BEGIN
  SELECT c.conname INTO _conname
  FROM pg_constraint c
  JOIN pg_class rel ON rel.oid = c.conrelid
  JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
  WHERE nsp.nspname = 'public'
    AND rel.relname = 'profiles'
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) ILIKE '%account_currency%';

  IF _conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.profiles DROP CONSTRAINT %I', _conname);
  END IF;
END $$;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_account_currency_check
  CHECK (account_currency IN ('USD', 'EUR', 'GBP', 'NGN', 'ZAR', 'CAD', 'AUD', 'NZD', 'CHF', 'JPY'));

-- 3. Optional broker hedging/netting mode and account leverage for stacking & margin checks
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS account_hedging_mode text NOT NULL DEFAULT 'hedging'
    CHECK (account_hedging_mode IN ('hedging', 'netting')),
  ADD COLUMN IF NOT EXISTS account_leverage integer
    CHECK (account_leverage IS NULL OR (account_leverage >= 1 AND account_leverage <= 2000));
