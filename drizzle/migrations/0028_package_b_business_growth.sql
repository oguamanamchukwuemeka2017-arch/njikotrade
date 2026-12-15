-- Package B: Business, Finance, Growth & Operational Controls
-- Local candidate migration (DO NOT APPLY TO PRODUCTION WITHOUT EXPLICIT APPROVAL).
-- All new tables are server-only (RLS enabled, REVOKE ALL from PUBLIC/anon/authenticated,
-- GRANT ALL to service_role, explicit deny policies for anon/authenticated).

-- ============================================================================
-- 1. Finance & Budgets
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.admin_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  currency text NOT NULL DEFAULT 'NGN',
  fx_rate_to_ngn numeric(14,4),
  ngn_equivalent numeric(14,2),
  expense_date date NOT NULL,
  category text NOT NULL CHECK (
    category IN (
      'cloudflare',
      'supabase',
      'gemini',
      'resend',
      'domain_infrastructure',
      'meta_ads',
      'google_youtube_ads',
      'other_marketing',
      'payment_processing',
      'dev_tools',
      'antigravity_ai_credits',
      'customer_support',
      'staff_contractors',
      'creator_payouts',
      'other_operating'
    )
  ),
  provider text,
  reference text,
  description text,
  payment_status text NOT NULL DEFAULT 'paid' CHECK (payment_status IN ('paid', 'pending', 'overdue', 'void')),
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_expenses_date
  ON public.admin_expenses (expense_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_expenses_status_date
  ON public.admin_expenses (payment_status, expense_date DESC);

CREATE INDEX IF NOT EXISTS idx_admin_expenses_category_date
  ON public.admin_expenses (category, expense_date DESC);

ALTER TABLE public.admin_expenses ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_expenses FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_expenses TO service_role;

DROP POLICY IF EXISTS "admin_expenses server only" ON public.admin_expenses;
CREATE POLICY "admin_expenses server only"
  ON public.admin_expenses
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);


CREATE TABLE IF NOT EXISTS public.admin_other_income (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  currency text NOT NULL DEFAULT 'NGN',
  fx_rate_to_ngn numeric(14,4),
  ngn_equivalent numeric(14,2),
  income_date date NOT NULL,
  category text NOT NULL CHECK (category IN ('advertising', 'other_approved')),
  source text,
  reference text,
  description text,
  verified boolean NOT NULL DEFAULT false,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_other_income_date
  ON public.admin_other_income (income_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_other_income_category_date
  ON public.admin_other_income (category, income_date DESC);

CREATE INDEX IF NOT EXISTS idx_admin_other_income_verified_date
  ON public.admin_other_income (verified, income_date DESC);

ALTER TABLE public.admin_other_income ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_other_income FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_other_income TO service_role;

DROP POLICY IF EXISTS "admin_other_income server only" ON public.admin_other_income;
CREATE POLICY "admin_other_income server only"
  ON public.admin_other_income
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);


CREATE TABLE IF NOT EXISTS public.admin_budget_allocations (
  category text PRIMARY KEY,
  label text NOT NULL,
  allocation_pct numeric(5,2) NOT NULL CHECK (allocation_pct >= 0 AND allocation_pct <= 100),
  monthly_budget_ngn numeric(14,2) NOT NULL DEFAULT 0 CHECK (monthly_budget_ngn >= 0),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_budget_allocations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_budget_allocations FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_budget_allocations TO service_role;

DROP POLICY IF EXISTS "admin_budget_allocations server only" ON public.admin_budget_allocations;
CREATE POLICY "admin_budget_allocations server only"
  ON public.admin_budget_allocations
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

INSERT INTO public.admin_budget_allocations (category, label, allocation_pct, monthly_budget_ngn)
VALUES
  ('infrastructure', 'Infrastructure & Hosting', 20.00, 0),
  ('advertising', 'Advertising & Growth', 25.00, 0),
  ('product_development', 'Product Development', 20.00, 0),
  ('emergency_reserves', 'Emergency Reserves', 15.00, 0),
  ('owner_distributions', 'Owner Distributions', 10.00, 0),
  ('taxes_obligations', 'Taxes & Obligations', 10.00, 0)
ON CONFLICT (category) DO NOTHING;


-- Additive nullable reconciliation/FX columns on public.payment_intents
ALTER TABLE public.payment_intents
  ADD COLUMN IF NOT EXISTS provider_fee numeric(14,2),
  ADD COLUMN IF NOT EXISTS net_amount numeric(14,2),
  ADD COLUMN IF NOT EXISTS fx_rate_ngn_per_usd numeric(14,4),
  ADD COLUMN IF NOT EXISTS ngn_equivalent numeric(14,2),
  ADD COLUMN IF NOT EXISTS reconciliation_status text DEFAULT 'unreviewed',
  ADD COLUMN IF NOT EXISTS reconciliation_note text,
  ADD COLUMN IF NOT EXISTS reconciled_at timestamptz,
  ADD COLUMN IF NOT EXISTS reconciled_by uuid;

CREATE INDEX IF NOT EXISTS idx_payment_intents_reconciliation_status
  ON public.payment_intents (reconciliation_status, created_at DESC);

-- Prevent anon/authenticated roles from updating reconciliation/FX/fee columns on public.payment_intents
REVOKE UPDATE (
  provider_fee,
  net_amount,
  fx_rate_ngn_per_usd,
  ngn_equivalent,
  reconciliation_status,
  reconciliation_note,
  reconciled_at,
  reconciled_by
) ON TABLE public.payment_intents FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.guard_payment_intents_reconciliation_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    NEW.provider_fee := OLD.provider_fee;
    NEW.net_amount := OLD.net_amount;
    NEW.fx_rate_ngn_per_usd := OLD.fx_rate_ngn_per_usd;
    NEW.ngn_equivalent := OLD.ngn_equivalent;
    NEW.reconciliation_status := OLD.reconciliation_status;
    NEW.reconciliation_note := OLD.reconciliation_note;
    NEW.reconciled_at := OLD.reconciled_at;
    NEW.reconciled_by := OLD.reconciled_by;
  END IF;
  RETURN NEW;
END $function$;

DROP TRIGGER IF EXISTS trg_guard_payment_intents_reconciliation ON public.payment_intents;
CREATE TRIGGER trg_guard_payment_intents_reconciliation
  BEFORE UPDATE ON public.payment_intents
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_payment_intents_reconciliation_fields();


-- ============================================================================
-- 2. Advertising Campaigns
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.admin_ad_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  platform text NOT NULL,
  start_date date,
  end_date date,
  budget_ngn numeric(14,2) DEFAULT 0,
  actual_spend_ngn numeric(14,2) DEFAULT 0,
  impressions integer DEFAULT 0,
  reach integer DEFAULT 0,
  clicks integer DEFAULT 0,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'completed', 'archived')),
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  notes text,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_ad_campaigns_status_start
  ON public.admin_ad_campaigns (status, start_date DESC);

CREATE INDEX IF NOT EXISTS idx_admin_ad_campaigns_created_at
  ON public.admin_ad_campaigns (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_ad_campaigns_utm
  ON public.admin_ad_campaigns (utm_source, utm_medium, utm_campaign);

ALTER TABLE public.admin_ad_campaigns ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_ad_campaigns FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_ad_campaigns TO service_role;

DROP POLICY IF EXISTS "admin_ad_campaigns server only" ON public.admin_ad_campaigns;
CREATE POLICY "admin_ad_campaigns server only"
  ON public.admin_ad_campaigns
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);


-- Additive utm_content column on public.user_acquisition_attribution
ALTER TABLE public.user_acquisition_attribution
  ADD COLUMN IF NOT EXISTS utm_content text;

CREATE INDEX IF NOT EXISTS idx_user_acquisition_attribution_utm_content
  ON public.user_acquisition_attribution (utm_campaign, utm_content)
  WHERE utm_content IS NOT NULL;

REVOKE INSERT, UPDATE, DELETE ON TABLE public.user_acquisition_attribution FROM PUBLIC, anon, authenticated;


-- ============================================================================
-- 3. Engagement, Reactivation & Operational Alerts
-- ============================================================================

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS marketing_opt_out boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS marketing_opt_out_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS marketing_email_opt_in_at timestamptz NULL;

-- Additive trigger protecting marketing consent timestamps on profiles without
-- weakening or altering existing guard_subscription_fields() behavior:
-- - authenticated users may self-assert opt-out or opt-in ONLY for their own row
--   (auth.uid() = id) and server stamps the timestamp cleanly;
-- - anon cannot modify marketing consent fields;
-- - admins cannot forge another user's marketing_email_opt_in_at via client roles.
CREATE OR REPLACE FUNCTION public.guard_profile_marketing_consent_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
BEGIN
  IF current_user = 'anon' THEN
    NEW.marketing_opt_out := OLD.marketing_opt_out;
    NEW.marketing_opt_out_at := OLD.marketing_opt_out_at;
    NEW.marketing_email_opt_in_at := OLD.marketing_email_opt_in_at;
  ELSIF current_user = 'authenticated' THEN
    IF auth.uid() IS DISTINCT FROM OLD.id THEN
      NEW.marketing_opt_out := OLD.marketing_opt_out;
      NEW.marketing_opt_out_at := OLD.marketing_opt_out_at;
      NEW.marketing_email_opt_in_at := OLD.marketing_email_opt_in_at;
    ELSE
      IF NEW.marketing_opt_out IS DISTINCT FROM OLD.marketing_opt_out THEN
        NEW.marketing_opt_out_at := CASE WHEN NEW.marketing_opt_out THEN now() ELSE NULL END;
      ELSE
        NEW.marketing_opt_out_at := OLD.marketing_opt_out_at;
      END IF;
      IF NEW.marketing_email_opt_in_at IS DISTINCT FROM OLD.marketing_email_opt_in_at THEN
        IF NEW.marketing_email_opt_in_at IS NOT NULL THEN
          NEW.marketing_email_opt_in_at := now();
        END IF;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $function$;

DROP TRIGGER IF EXISTS trg_guard_profile_marketing_consent ON public.profiles;
CREATE TRIGGER trg_guard_profile_marketing_consent
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_profile_marketing_consent_fields();


CREATE TABLE IF NOT EXISTS public.admin_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('reactivation', 'engagement')),
  template_key text NOT NULL,
  name text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('email', 'push', 'in_app')),
  segment_key text NOT NULL,
  subject text,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'paused', 'cancelled')),
  is_transactional boolean NOT NULL DEFAULT false,
  test_mode boolean NOT NULL DEFAULT true,
  scheduled_for timestamptz,
  frequency_cap_hours integer NOT NULL DEFAULT 72,
  quiet_hours_start integer NOT NULL DEFAULT 22,
  quiet_hours_end integer NOT NULL DEFAULT 7,
  exclusion_rules jsonb NOT NULL DEFAULT '{}'::jsonb,
  estimated_audience integer NOT NULL DEFAULT 0,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_campaigns_kind_status_sched
  ON public.admin_campaigns (kind, status, scheduled_for DESC);

CREATE INDEX IF NOT EXISTS idx_admin_campaigns_created_at
  ON public.admin_campaigns (created_at DESC);

ALTER TABLE public.admin_campaigns ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_campaigns FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_campaigns TO service_role;

DROP POLICY IF EXISTS "admin_campaigns server only" ON public.admin_campaigns;
CREATE POLICY "admin_campaigns server only"
  ON public.admin_campaigns
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);


CREATE TABLE IF NOT EXISTS public.admin_campaign_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid REFERENCES public.admin_campaigns(id) ON DELETE CASCADE,
  user_id uuid,
  channel text NOT NULL,
  status text NOT NULL CHECK (status IN ('queued', 'sent', 'skipped', 'failed', 'cancelled')),
  skip_reason text,
  idempotency_key text UNIQUE,
  error_detail text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_admin_campaign_deliveries_campaign_status
  ON public.admin_campaign_deliveries (campaign_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_campaign_deliveries_user_created
  ON public.admin_campaign_deliveries (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_campaign_deliveries_status_created
  ON public.admin_campaign_deliveries (status, created_at DESC);

ALTER TABLE public.admin_campaign_deliveries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_campaign_deliveries FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_campaign_deliveries TO service_role;

DROP POLICY IF EXISTS "admin_campaign_deliveries server only" ON public.admin_campaign_deliveries;
CREATE POLICY "admin_campaign_deliveries server only"
  ON public.admin_campaign_deliveries
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);


CREATE TABLE IF NOT EXISTS public.admin_operational_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  severity text NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
  source text NOT NULL,
  alert_key text NOT NULL,
  title text NOT NULL,
  detail text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
  resolved_by uuid,
  resolved_at timestamptz,
  resolution_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_admin_alerts_open_key
  ON public.admin_operational_alerts (alert_key)
  WHERE status = 'open';

CREATE INDEX IF NOT EXISTS idx_admin_operational_alerts_status_severity
  ON public.admin_operational_alerts (status, severity, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_operational_alerts_created_at
  ON public.admin_operational_alerts (created_at DESC);

ALTER TABLE public.admin_operational_alerts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_operational_alerts FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_operational_alerts TO service_role;

DROP POLICY IF EXISTS "admin_operational_alerts server only" ON public.admin_operational_alerts;
CREATE POLICY "admin_operational_alerts server only"
  ON public.admin_operational_alerts
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);


CREATE TABLE IF NOT EXISTS public.admin_health_thresholds (
  key text PRIMARY KEY,
  label text NOT NULL,
  warning_value numeric(14,2) NOT NULL,
  critical_value numeric(14,2) NOT NULL,
  unit text NOT NULL DEFAULT '%',
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_health_thresholds ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_health_thresholds FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_health_thresholds TO service_role;

DROP POLICY IF EXISTS "admin_health_thresholds server only" ON public.admin_health_thresholds;
CREATE POLICY "admin_health_thresholds server only"
  ON public.admin_health_thresholds
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

INSERT INTO public.admin_health_thresholds (key, label, warning_value, critical_value, unit)
VALUES
  ('scan_failure_rate_pct', 'Scan Failure Rate', 5.00, 15.00, '%'),
  ('webhook_failure_rate_pct', 'Payment Webhook Failure Rate', 2.00, 10.00, '%'),
  ('pending_payment_backlog_count', 'Pending Payment Backlog', 10.00, 30.00, 'count'),
  ('unresolved_trades_backlog_count', 'Unresolved Trades Backlog', 25.00, 75.00, 'count'),
  ('storage_footprint_mb', 'Chart Upload Storage Footprint', 4000.00, 8000.00, 'MB')
ON CONFLICT (key) DO NOTHING;


-- ============================================================================
-- 4. Referrals & Affiliates
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.referral_program_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id = true),
  referrer_reward integer NOT NULL DEFAULT 5,
  referred_reward integer NOT NULL DEFAULT 50,
  proposed_affiliate_commission_pct numeric(5,2) NOT NULL DEFAULT 10.00,
  affiliate_rules_active boolean NOT NULL DEFAULT false,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.referral_program_settings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.referral_program_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.referral_program_settings TO service_role;

DROP POLICY IF EXISTS "referral_program_settings server only" ON public.referral_program_settings;
CREATE POLICY "referral_program_settings server only"
  ON public.referral_program_settings
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

INSERT INTO public.referral_program_settings (id, affiliate_rules_active)
VALUES (true, false)
ON CONFLICT (id) DO NOTHING;


CREATE TABLE IF NOT EXISTS public.affiliate_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  affiliate_code text NOT NULL UNIQUE,
  display_name text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused')),
  proposed_commission_pct numeric(5,2) NOT NULL DEFAULT 10.00,
  commission_active boolean NOT NULL DEFAULT false,
  notes text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_affiliate_profiles_status_created
  ON public.affiliate_profiles (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_affiliate_profiles_user_id
  ON public.affiliate_profiles (user_id);

ALTER TABLE public.affiliate_profiles ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.affiliate_profiles FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.affiliate_profiles TO service_role;

DROP POLICY IF EXISTS "affiliate_profiles server only" ON public.affiliate_profiles;
CREATE POLICY "affiliate_profiles server only"
  ON public.affiliate_profiles
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);


CREATE TABLE IF NOT EXISTS public.affiliate_commissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  affiliate_id uuid NOT NULL REFERENCES public.affiliate_profiles(id) ON DELETE CASCADE,
  referred_user_id uuid NOT NULL,
  payment_intent_id uuid,
  basis_amount_ngn numeric(14,2) NOT NULL DEFAULT 0,
  commission_pct numeric(5,2) NOT NULL DEFAULT 0,
  commission_amount_ngn numeric(14,2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review', 'approved', 'rejected', 'void')),
  idempotency_key text NOT NULL UNIQUE,
  review_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  reviewed_by uuid
);

CREATE INDEX IF NOT EXISTS idx_affiliate_commissions_affiliate_status
  ON public.affiliate_commissions (affiliate_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_affiliate_commissions_referred_user
  ON public.affiliate_commissions (referred_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_affiliate_commissions_status_created
  ON public.affiliate_commissions (status, created_at DESC);

ALTER TABLE public.affiliate_commissions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.affiliate_commissions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.affiliate_commissions TO service_role;

DROP POLICY IF EXISTS "affiliate_commissions server only" ON public.affiliate_commissions;
CREATE POLICY "affiliate_commissions server only"
  ON public.affiliate_commissions
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);
