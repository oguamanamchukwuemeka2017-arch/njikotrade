-- Package C: Technical Reliability, Reporting Accuracy, Engagement, Mobile & Infrastructure Independence
-- Local candidate migration (DO NOT APPLY TO PRODUCTION WITHOUT EXPLICIT APPROVAL).
-- Strictly additive & idempotent. Preserves Master Prompt v39.0, trading intelligence,
-- payment checkout/recovery logic, monetization settings, and historical customer balances.

-- ============================================================================
-- C01: Historical Payment Reconciliation Records (Additive, Non-Destructive)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.admin_historical_payment_reconciliation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_table text NOT NULL CHECK (source_table IN ('credit_transactions', 'payment_intents', 'manual_ledger')),
  source_record_id text NOT NULL,
  reference text NOT NULL,
  user_id uuid,
  provider text NOT NULL DEFAULT 'unknown' CHECK (provider IN ('korapay', 'paystack', 'blockbee', 'nowpayments', 'unknown')),
  payment_kind text NOT NULL DEFAULT 'unknown' CHECK (payment_kind IN ('subscription', 'topup', 'usd_deposit', 'other', 'unknown')),
  gross_amount numeric(14,2) NOT NULL CHECK (gross_amount >= 0),
  currency text NOT NULL DEFAULT 'NGN',
  provider_fee numeric(14,2),
  net_amount numeric(14,2),
  fx_rate_ngn_per_usd numeric(14,4),
  ngn_equivalent numeric(14,2),
  evidence_source text NOT NULL DEFAULT 'description_explicit_amount' CHECK (
    evidence_source IN ('payment_intent', 'description_explicit_amount', 'provider_api_verify', 'admin_manual_verified')
  ),
  verification_status text NOT NULL DEFAULT 'pending_review' CHECK (
    verification_status IN ('pending_review', 'verified', 'mismatch', 'ignored')
  ),
  note text,
  reconciled_by uuid,
  reconciled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source_table, source_record_id)
);

CREATE INDEX IF NOT EXISTS idx_admin_hist_pay_recon_ref
  ON public.admin_historical_payment_reconciliation (reference);

CREATE INDEX IF NOT EXISTS idx_admin_hist_pay_recon_status
  ON public.admin_historical_payment_reconciliation (verification_status, created_at DESC);

ALTER TABLE public.admin_historical_payment_reconciliation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_historical_payment_reconciliation FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_historical_payment_reconciliation TO service_role;

DROP POLICY IF EXISTS "admin_historical_payment_reconciliation server only" ON public.admin_historical_payment_reconciliation;
CREATE POLICY "admin_historical_payment_reconciliation server only"
  ON public.admin_historical_payment_reconciliation
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);


-- ============================================================================
-- C04: Unresolved Trades Sweep Function Fix (pg_safeupdate compatible)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.flag_unresolved_trades()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _n int := 0;
  _now timestamptz := now();
BEGIN
  WITH flagged AS (
    UPDATE public.trades
      SET unresolved = true, unresolved_at = _now
    WHERE settled_at IS NULL
      AND unresolved = false
      AND resolution_deadline_at IS NOT NULL
      AND resolution_deadline_at < _now
    RETURNING id, user_id
  )
  SELECT count(*) INTO _n FROM flagged;

  UPDATE public.profiles p
    SET unresolved_trades = COALESCE((
      SELECT count(*)::integer FROM public.trades t
      WHERE t.user_id = p.id
        AND t.unresolved = true
        AND t.settled_at IS NULL
    ), 0)
  WHERE p.id IS NOT NULL
    AND p.unresolved_trades IS DISTINCT FROM COALESCE((
      SELECT count(*)::integer FROM public.trades t
      WHERE t.user_id = p.id
        AND t.unresolved = true
        AND t.settled_at IS NULL
    ), 0);

  RETURN _n;
END;
$function$;

REVOKE ALL ON FUNCTION public.flag_unresolved_trades() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flag_unresolved_trades() TO service_role;


-- ============================================================================
-- C05: Rewarded Ad Unlock Server Verification & Replay Protection
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.rewarded_ad_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  nonce_token text NOT NULL UNIQUE,
  network text NOT NULL CHECK (network IN ('admob', 'unity', 'web', 'stub')),
  status text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'claimed', 'rejected', 'expired')),
  ssv_verified boolean NOT NULL DEFAULT false,
  ssv_transaction_id text,
  credits_granted integer NOT NULL DEFAULT 0 CHECK (credits_granted >= 0),
  reject_reason text,
  ip_hash text,
  user_agent_hash text,
  expires_at timestamptz NOT NULL,
  claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_rewarded_ad_events_ssv_tx
  ON public.rewarded_ad_events (ssv_transaction_id)
  WHERE ssv_transaction_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_rewarded_ad_events_user_created
  ON public.rewarded_ad_events (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_rewarded_ad_events_status_created
  ON public.rewarded_ad_events (status, created_at DESC);

ALTER TABLE public.rewarded_ad_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.rewarded_ad_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.rewarded_ad_events TO service_role;

DROP POLICY IF EXISTS "rewarded_ad_events server only" ON public.rewarded_ad_events;
CREATE POLICY "rewarded_ad_events server only"
  ON public.rewarded_ad_events
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);


-- ============================================================================
-- C08: Consent-Protected Email & Push Engagement Preferences + Campaign Safeguards
-- ============================================================================

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS marketing_push_opt_in boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS marketing_push_opt_in_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS marketing_email_unsubscribed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS marketing_push_unsubscribed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS marketing_unsubscribed_at timestamptz NULL;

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
    NEW.marketing_push_opt_in := OLD.marketing_push_opt_in;
    NEW.marketing_push_opt_in_at := OLD.marketing_push_opt_in_at;
    NEW.marketing_email_unsubscribed := OLD.marketing_email_unsubscribed;
    NEW.marketing_push_unsubscribed := OLD.marketing_push_unsubscribed;
    NEW.marketing_unsubscribed_at := OLD.marketing_unsubscribed_at;
  ELSIF current_user = 'authenticated' THEN
    IF auth.uid() IS DISTINCT FROM OLD.id THEN
      NEW.marketing_opt_out := OLD.marketing_opt_out;
      NEW.marketing_opt_out_at := OLD.marketing_opt_out_at;
      NEW.marketing_email_opt_in_at := OLD.marketing_email_opt_in_at;
      NEW.marketing_push_opt_in := OLD.marketing_push_opt_in;
      NEW.marketing_push_opt_in_at := OLD.marketing_push_opt_in_at;
      NEW.marketing_email_unsubscribed := OLD.marketing_email_unsubscribed;
      NEW.marketing_push_unsubscribed := OLD.marketing_push_unsubscribed;
      NEW.marketing_unsubscribed_at := OLD.marketing_unsubscribed_at;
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

      IF NEW.marketing_push_opt_in IS DISTINCT FROM OLD.marketing_push_opt_in THEN
        NEW.marketing_push_opt_in_at := CASE WHEN NEW.marketing_push_opt_in THEN now() ELSE NULL END;
      ELSE
        NEW.marketing_push_opt_in_at := OLD.marketing_push_opt_in_at;
      END IF;

      IF (NEW.marketing_email_unsubscribed IS DISTINCT FROM OLD.marketing_email_unsubscribed)
         OR (NEW.marketing_push_unsubscribed IS DISTINCT FROM OLD.marketing_push_unsubscribed) THEN
        IF NEW.marketing_email_unsubscribed OR NEW.marketing_push_unsubscribed THEN
          NEW.marketing_unsubscribed_at := now();
        ELSE
          NEW.marketing_unsubscribed_at := NULL;
        END IF;
      ELSE
        NEW.marketing_unsubscribed_at := OLD.marketing_unsubscribed_at;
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

ALTER TABLE public.admin_campaigns
  ADD COLUMN IF NOT EXISTS approval_status text NOT NULL DEFAULT 'draft',
  ADD COLUMN IF NOT EXISTS approved_by uuid,
  ADD COLUMN IF NOT EXISTS approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS test_recipient_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  ADD COLUMN IF NOT EXISTS batch_size integer NOT NULL DEFAULT 50,
  ADD COLUMN IF NOT EXISTS max_retries integer NOT NULL DEFAULT 2,
  ADD COLUMN IF NOT EXISTS utm_source text,
  ADD COLUMN IF NOT EXISTS utm_medium text,
  ADD COLUMN IF NOT EXISTS utm_campaign text;

ALTER TABLE public.admin_campaign_deliveries
  ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_retry_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS provider_message_id text,
  ADD COLUMN IF NOT EXISTS suppression_reason text;

CREATE INDEX IF NOT EXISTS idx_admin_campaign_deliveries_retry
  ON public.admin_campaign_deliveries (status, next_retry_at)
  WHERE next_retry_at IS NOT NULL;


-- ============================================================================
-- C10: Native Mobile Push Token Registry (Capacitor / FCM / APNs)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.native_push_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  platform text NOT NULL CHECK (platform IN ('android', 'ios', 'web')),
  device_id text NOT NULL,
  fcm_token text NOT NULL,
  app_version text,
  notifications_enabled boolean NOT NULL DEFAULT true,
  marketing_push_enabled boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  signed_out_at timestamptz,
  invalidated_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, device_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_native_push_devices_active_token
  ON public.native_push_devices (fcm_token)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_native_push_devices_user_active
  ON public.native_push_devices (user_id, is_active, updated_at DESC);

ALTER TABLE public.native_push_devices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.native_push_devices FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.native_push_devices TO service_role;

DROP POLICY IF EXISTS "native_push_devices server only" ON public.native_push_devices;
CREATE POLICY "native_push_devices server only"
  ON public.native_push_devices
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);


-- ============================================================================
-- C12 & C13: Storage Migration Checkpoints & Safe Reference-Verified Cleanup Runs
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.storage_migration_checkpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_key text NOT NULL,
  bucket text NOT NULL,
  object_path text NOT NULL,
  source_url text,
  target_provider text NOT NULL DEFAULT 'r2' CHECK (target_provider IN ('r2', 'supabase_storage', 'b2')),
  sha256_checksum text,
  byte_size bigint,
  content_type text,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'copied', 'verified', 'failed', 'rolled_back')),
  error_detail text,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_key, bucket, object_path)
);

CREATE INDEX IF NOT EXISTS idx_storage_migration_run_status
  ON public.storage_migration_checkpoints (run_key, status, updated_at DESC);

ALTER TABLE public.storage_migration_checkpoints ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.storage_migration_checkpoints FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.storage_migration_checkpoints TO service_role;

DROP POLICY IF EXISTS "storage_migration_checkpoints server only" ON public.storage_migration_checkpoints;
CREATE POLICY "storage_migration_checkpoints server only"
  ON public.storage_migration_checkpoints
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);


CREATE TABLE IF NOT EXISTS public.storage_cleanup_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket text NOT NULL,
  dry_run boolean NOT NULL DEFAULT true,
  cutoff_days integer NOT NULL DEFAULT 30,
  candidate_count integer NOT NULL DEFAULT 0,
  protected_count integer NOT NULL DEFAULT 0,
  deleted_count integer NOT NULL DEFAULT 0,
  reclaimed_bytes bigint NOT NULL DEFAULT 0,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_storage_cleanup_runs_bucket_created
  ON public.storage_cleanup_runs (bucket, created_at DESC);

ALTER TABLE public.storage_cleanup_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.storage_cleanup_runs FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.storage_cleanup_runs TO service_role;

DROP POLICY IF EXISTS "storage_cleanup_runs server only" ON public.storage_cleanup_runs;
CREATE POLICY "storage_cleanup_runs server only"
  ON public.storage_cleanup_runs
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);


-- ============================================================================
-- C14: Durable Scan Queue Leases, Heartbeats & Retry Metadata (Additive)
-- ============================================================================

ALTER TABLE public.scan_jobs
  ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_heartbeat_at timestamptz,
  ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_attempts integer NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS last_retryable boolean,
  ADD COLUMN IF NOT EXISTS next_retry_at timestamptz,
  ADD COLUMN IF NOT EXISTS queue_enqueued_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_scan_jobs_lease_status
  ON public.scan_jobs (status, lease_expires_at)
  WHERE lease_expires_at IS NOT NULL;
