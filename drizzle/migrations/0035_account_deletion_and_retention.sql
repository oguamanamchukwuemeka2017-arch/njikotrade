-- Stage B Candidate Migration 0035 — Account Deletion & Retention Foundation
-- CANDIDATE MIGRATION ONLY — DO NOT apply to production without explicit owner approval
-- and confirmed final legal retention rules. Both deletion gates stay disabled by default,
-- and NO automatic purge job is scheduled in this migration.
--
-- Provisional policy design (awaiting final legal sign-off before setting config values):
--   * Accounting/tax records: provisional 7 years (2555 days) aligned with NTAA 2025 assessment-year
--     calculations + CAMA 2020 (ss.374-375), overridden whenever legal_hold = true.
--   * Resolved/dismissed abuse evidence: provisional 365 days unless legal_hold = true.
--   * Unresolved abuse evidence (pending/reviewing) & active disputes: retained while necessary (retention_until = NULL).
--   * Personal account information: erased upon completed deletion.

-- 1. Retention configuration table (retention periods remain NULL / unfinalized until owner approval)
CREATE TABLE IF NOT EXISTS public.account_retention_config (
  id boolean PRIMARY KEY DEFAULT true CHECK (id = true),
  deletion_enabled boolean NOT NULL DEFAULT false,
  manual_deletion_enabled boolean NOT NULL DEFAULT false,
  accounting_retention_days integer CHECK (accounting_retention_days IS NULL OR accounting_retention_days > 0),
  abuse_evidence_retention_days integer CHECK (abuse_evidence_retention_days IS NULL OR abuse_evidence_retention_days > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.account_retention_config
  ADD COLUMN IF NOT EXISTS manual_deletion_enabled boolean NOT NULL DEFAULT false;

INSERT INTO public.account_retention_config (
  id,
  deletion_enabled,
  manual_deletion_enabled,
  accounting_retention_days,
  abuse_evidence_retention_days
)
VALUES (true, false, false, NULL, NULL)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.account_retention_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.account_retention_config FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON TABLE public.account_retention_config TO service_role;

DROP POLICY IF EXISTS "account_retention_config server only" ON public.account_retention_config;
CREATE POLICY "account_retention_config server only"
  ON public.account_retention_config
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- 2. Idempotent & recoverable account deletion workflow state table
-- Prevents half-deleted accounts from remaining active if storage or auth user removal needs retry.
CREATE TABLE IF NOT EXISTS public.account_deletion_jobs (
  user_id uuid PRIMARY KEY,
  deleted_account_ref text NOT NULL,
  status text NOT NULL DEFAULT 'deleting'
    CHECK (status IN ('deleting', 'storage_cleanup', 'auth_cleanup', 'completed', 'failed_recoverable')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  storage_paths jsonb NOT NULL DEFAULT '[]'::jsonb,
  storage_cleaned_at timestamptz,
  auth_deleted_at timestamptz,
  entitlement_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_error text,
  attempt_count integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.account_deletion_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.account_deletion_jobs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.account_deletion_jobs TO service_role;

DROP POLICY IF EXISTS "account_deletion_jobs server only" ON public.account_deletion_jobs;
CREATE POLICY "account_deletion_jobs server only"
  ON public.account_deletion_jobs
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- 3. Preserve financial & accounting ledgers across user deletion (do NOT cascade-delete financial history or creator payout obligations)
ALTER TABLE public.payment_intents
  ADD COLUMN IF NOT EXISTS deleted_account_ref text,
  ADD COLUMN IF NOT EXISTS retention_until timestamptz,
  ADD COLUMN IF NOT EXISTS assessment_year integer,
  ADD COLUMN IF NOT EXISTS legal_hold boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS legal_hold_reason text;

ALTER TABLE public.credit_transactions
  ADD COLUMN IF NOT EXISTS deleted_account_ref text,
  ADD COLUMN IF NOT EXISTS retention_until timestamptz,
  ADD COLUMN IF NOT EXISTS assessment_year integer,
  ADD COLUMN IF NOT EXISTS legal_hold boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS legal_hold_reason text;

ALTER TABLE public.creator_payouts
  ADD COLUMN IF NOT EXISTS deleted_account_ref text,
  ADD COLUMN IF NOT EXISTS retention_until timestamptz,
  ADD COLUMN IF NOT EXISTS assessment_year integer,
  ADD COLUMN IF NOT EXISTS legal_hold boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS legal_hold_reason text;

ALTER TABLE public.payment_intents
  ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE public.payment_intents
  DROP CONSTRAINT IF EXISTS payment_intents_user_id_fkey;
ALTER TABLE public.payment_intents
  ADD CONSTRAINT payment_intents_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.credit_transactions
  ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE public.credit_transactions
  DROP CONSTRAINT IF EXISTS credit_transactions_user_id_fkey;
ALTER TABLE public.credit_transactions
  ADD CONSTRAINT credit_transactions_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.creator_payouts
  ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE public.creator_payouts
  DROP CONSTRAINT IF EXISTS creator_payouts_user_id_fkey;
ALTER TABLE public.creator_payouts
  ADD CONSTRAINT creator_payouts_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;

-- Preserve affiliate commission obligations/ledgers when an affiliate deletes their account
ALTER TABLE public.affiliate_commissions
  ADD COLUMN IF NOT EXISTS deleted_account_ref text,
  ADD COLUMN IF NOT EXISTS retention_until timestamptz,
  ADD COLUMN IF NOT EXISTS assessment_year integer,
  ADD COLUMN IF NOT EXISTS legal_hold boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS legal_hold_reason text;

ALTER TABLE public.affiliate_commissions
  ALTER COLUMN affiliate_id DROP NOT NULL;
ALTER TABLE public.affiliate_commissions
  DROP CONSTRAINT IF EXISTS affiliate_commissions_affiliate_id_fkey;
ALTER TABLE public.affiliate_commissions
  ADD CONSTRAINT affiliate_commissions_affiliate_id_fkey
  FOREIGN KEY (affiliate_id) REFERENCES public.affiliate_profiles(id) ON DELETE SET NULL;

-- Preserve admin visibility into historical payouts & unresolved shared trades when creator profiles are deleted
CREATE OR REPLACE FUNCTION public.admin_list_payouts(_status text DEFAULT NULL::text, _actor_user_id uuid DEFAULT NULL::uuid)
RETURNS TABLE(id uuid, user_id uuid, handle text, display_name text, amount_ngn integer, payout_details text, status text, admin_note text, requested_at timestamp with time zone, paid_at timestamp with time zone)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _actor uuid := COALESCE(_actor_user_id, auth.uid());
BEGIN
  IF _actor IS NULL OR NOT public.has_role(_actor, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  RETURN QUERY
    SELECT cp.id,
           cp.user_id,
           COALESCE(p.handle, CASE WHEN cp.user_id IS NULL THEN 'deleted_trader' ELSE NULL END),
           COALESCE(p.display_name, CASE WHEN cp.user_id IS NULL THEN COALESCE(cp.deleted_account_ref, 'Deleted Trader') ELSE NULL END),
           cp.amount_ngn,
           cp.payout_details,
           cp.status,
           cp.admin_note,
           cp.requested_at,
           cp.paid_at
    FROM public.creator_payouts cp
    LEFT JOIN public.profiles p ON p.id = cp.user_id
    WHERE _status IS NULL OR _status = '' OR cp.status = _status
    ORDER BY cp.requested_at DESC
    LIMIT 100;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_list_unresolved_trades(_actor_user_id uuid DEFAULT NULL::uuid)
RETURNS TABLE(id uuid, user_id uuid, handle text, pair text, timeframe text, trade_type text, created_at timestamp with time zone, resolution_deadline_at timestamp with time zone, unresolved_at timestamp with time zone)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _actor uuid := COALESCE(_actor_user_id, auth.uid());
BEGIN
  IF _actor IS NULL OR NOT public.has_role(_actor, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  RETURN QUERY
    SELECT t.id,
           t.user_id,
           COALESCE(p.handle, CASE WHEN t.user_id IS NULL THEN 'deleted_trader' ELSE NULL END),
           t.pair,
           t.timeframe,
           t.trade_type,
           t.created_at,
           t.resolution_deadline_at,
           t.unresolved_at
    FROM public.trades t
    LEFT JOIN public.profiles p ON p.id = t.user_id
    WHERE t.unresolved AND t.settled_at IS NULL
    ORDER BY t.unresolved_at DESC NULLS LAST
    LIMIT 100;
END;
$function$;

-- 3b. Active-account/session check for server middleware & direct write RLS (blocks cached non-expired JWTs on deleting accounts)
CREATE OR REPLACE FUNCTION public.auth_verify_active_request(_user_id uuid, _session_id uuid DEFAULT NULL::uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
  SELECT _user_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.account_deletion_jobs j WHERE j.user_id = _user_id)
     AND EXISTS (
       SELECT 1
       FROM auth.users u
       WHERE u.id = _user_id
         AND u.deleted_at IS NULL
         AND (u.banned_until IS NULL OR u.banned_until <= pg_catalog.now())
     )
     AND (
       _session_id IS NULL
       OR EXISTS (
         SELECT 1
         FROM auth.sessions s
         WHERE s.id = _session_id
           AND s.user_id = _user_id
           AND (s.not_after IS NULL OR s.not_after > pg_catalog.now())
       )
     );
$$;

REVOKE ALL ON FUNCTION public.auth_verify_active_request(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auth_verify_active_request(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.auth_not_deleting()
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT auth.uid() IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.account_deletion_jobs j WHERE j.user_id = auth.uid());
$$;

REVOKE ALL ON FUNCTION public.auth_not_deleting() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.auth_not_deleting() TO authenticated, service_role;

DROP POLICY IF EXISTS "trades block deleting insert" ON public.trades;
CREATE POLICY "trades block deleting insert" ON public.trades AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (public.auth_not_deleting());
DROP POLICY IF EXISTS "trades block deleting update" ON public.trades;
CREATE POLICY "trades block deleting update" ON public.trades AS RESTRICTIVE FOR UPDATE TO authenticated USING (public.auth_not_deleting()) WITH CHECK (public.auth_not_deleting());
DROP POLICY IF EXISTS "trades block deleting delete" ON public.trades;
CREATE POLICY "trades block deleting delete" ON public.trades AS RESTRICTIVE FOR DELETE TO authenticated USING (public.auth_not_deleting());

DROP POLICY IF EXISTS "profiles block deleting update" ON public.profiles;
CREATE POLICY "profiles block deleting update" ON public.profiles AS RESTRICTIVE FOR UPDATE TO authenticated USING (public.auth_not_deleting()) WITH CHECK (public.auth_not_deleting());

DROP POLICY IF EXISTS "comments block deleting insert" ON public.trade_comments;
CREATE POLICY "comments block deleting insert" ON public.trade_comments AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (public.auth_not_deleting());
DROP POLICY IF EXISTS "comments block deleting update" ON public.trade_comments;
CREATE POLICY "comments block deleting update" ON public.trade_comments AS RESTRICTIVE FOR UPDATE TO authenticated USING (public.auth_not_deleting()) WITH CHECK (public.auth_not_deleting());
DROP POLICY IF EXISTS "comments block deleting delete" ON public.trade_comments;
CREATE POLICY "comments block deleting delete" ON public.trade_comments AS RESTRICTIVE FOR DELETE TO authenticated USING (public.auth_not_deleting());

DROP POLICY IF EXISTS "likes block deleting insert" ON public.trade_likes;
CREATE POLICY "likes block deleting insert" ON public.trade_likes AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK (public.auth_not_deleting());
DROP POLICY IF EXISTS "likes block deleting delete" ON public.trade_likes;
CREATE POLICY "likes block deleting delete" ON public.trade_likes AS RESTRICTIVE FOR DELETE TO authenticated USING (public.auth_not_deleting());

-- Block ALL direct PostgREST & Realtime reads/writes/subscriptions for deleting/revoked accounts across user & messaging tables
DROP POLICY IF EXISTS "trades block deleting select" ON public.trades;
CREATE POLICY "trades block deleting select" ON public.trades AS RESTRICTIVE FOR SELECT TO authenticated USING (public.auth_not_deleting());
DROP POLICY IF EXISTS "profiles block deleting select" ON public.profiles;
CREATE POLICY "profiles block deleting select" ON public.profiles AS RESTRICTIVE FOR SELECT TO authenticated USING (public.auth_not_deleting());
DROP POLICY IF EXISTS "trade_unlocks block deleting all" ON public.trade_unlocks;
CREATE POLICY "trade_unlocks block deleting all" ON public.trade_unlocks AS RESTRICTIVE FOR ALL TO authenticated USING (public.auth_not_deleting()) WITH CHECK (public.auth_not_deleting());
DROP POLICY IF EXISTS "notifications block deleting all" ON public.notifications;
CREATE POLICY "notifications block deleting all" ON public.notifications AS RESTRICTIVE FOR ALL TO authenticated USING (public.auth_not_deleting()) WITH CHECK (public.auth_not_deleting());
DROP POLICY IF EXISTS "scan_jobs block deleting all" ON public.scan_jobs;
CREATE POLICY "scan_jobs block deleting all" ON public.scan_jobs AS RESTRICTIVE FOR ALL TO authenticated USING (public.auth_not_deleting()) WITH CHECK (public.auth_not_deleting());
DROP POLICY IF EXISTS "scan_alerts block deleting all" ON public.scan_alerts;
CREATE POLICY "scan_alerts block deleting all" ON public.scan_alerts AS RESTRICTIVE FOR ALL TO authenticated USING (public.auth_not_deleting()) WITH CHECK (public.auth_not_deleting());
DROP POLICY IF EXISTS "trading_accounts block deleting all" ON public.trading_accounts;
CREATE POLICY "trading_accounts block deleting all" ON public.trading_accounts AS RESTRICTIVE FOR ALL TO authenticated USING (public.auth_not_deleting()) WITH CHECK (public.auth_not_deleting());
DROP POLICY IF EXISTS "payment_intents block deleting all" ON public.payment_intents;
CREATE POLICY "payment_intents block deleting all" ON public.payment_intents AS RESTRICTIVE FOR ALL TO authenticated USING (public.auth_not_deleting()) WITH CHECK (public.auth_not_deleting());
DROP POLICY IF EXISTS "credit_transactions block deleting all" ON public.credit_transactions;
CREATE POLICY "credit_transactions block deleting all" ON public.credit_transactions AS RESTRICTIVE FOR ALL TO authenticated USING (public.auth_not_deleting()) WITH CHECK (public.auth_not_deleting());
DROP POLICY IF EXISTS "creator_payouts block deleting all" ON public.creator_payouts;
CREATE POLICY "creator_payouts block deleting all" ON public.creator_payouts AS RESTRICTIVE FOR ALL TO authenticated USING (public.auth_not_deleting()) WITH CHECK (public.auth_not_deleting());
DROP POLICY IF EXISTS "follows block deleting all" ON public.follows;
CREATE POLICY "follows block deleting all" ON public.follows AS RESTRICTIVE FOR ALL TO authenticated USING (public.auth_not_deleting()) WITH CHECK (public.auth_not_deleting());
DROP POLICY IF EXISTS "dm_threads block deleting all" ON public.dm_threads;
CREATE POLICY "dm_threads block deleting all" ON public.dm_threads AS RESTRICTIVE FOR ALL TO authenticated USING (public.auth_not_deleting()) WITH CHECK (public.auth_not_deleting());
DROP POLICY IF EXISTS "dm_messages block deleting all" ON public.dm_messages;
CREATE POLICY "dm_messages block deleting all" ON public.dm_messages AS RESTRICTIVE FOR ALL TO authenticated USING (public.auth_not_deleting()) WITH CHECK (public.auth_not_deleting());
DROP POLICY IF EXISTS "push_subscriptions block deleting all" ON public.push_subscriptions;
CREATE POLICY "push_subscriptions block deleting all" ON public.push_subscriptions AS RESTRICTIVE FOR ALL TO authenticated USING (public.auth_not_deleting()) WITH CHECK (public.auth_not_deleting());
DROP POLICY IF EXISTS "native_push_devices block deleting all" ON public.native_push_devices;
CREATE POLICY "native_push_devices block deleting all" ON public.native_push_devices AS RESTRICTIVE FOR ALL TO authenticated USING (public.auth_not_deleting()) WITH CHECK (public.auth_not_deleting());

-- Apply storage.objects restrictive policy when executed by storage-owning role (supabase_storage_admin).
-- When applied via migration runner (postgres), apply companion storage.objects RLS in Supabase Dashboard -> Storage -> Policies
-- (either AS RESTRICTIVE "storage block deleting all" or appending `AND public.auth_not_deleting()` to the 4 chart-uploads policies).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'storage' AND table_name = 'objects') THEN
    EXECUTE 'DROP POLICY IF EXISTS "storage block deleting all" ON storage.objects';
    EXECUTE 'CREATE POLICY "storage block deleting all" ON storage.objects AS RESTRICTIVE FOR ALL TO authenticated USING (public.auth_not_deleting()) WITH CHECK (public.auth_not_deleting())';
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'Run storage.objects restrictive policy (or append public.auth_not_deleting() to chart-uploads policies) as supabase_storage_admin in Supabase Storage dashboard.';
END;
$$;

-- 4. Anonymize eligible shared community trades cleanly while deleting private/unshared scans
ALTER TABLE public.trades
  ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE public.trades
  DROP CONSTRAINT IF EXISTS trades_user_id_fkey;
ALTER TABLE public.trades
  ADD CONSTRAINT trades_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;

-- 5. Update DM tables to allow safe user deletion without violating foreign keys:
--    - Keep thread history readable by remaining active participants with deleted side anonymized
--    - Block any new messages or pushes to deleted participants
--    - Preserve submitted abuse reports and evidence cleanly
ALTER TABLE public.dm_privacy_settings
  DROP CONSTRAINT IF EXISTS dm_privacy_settings_user_id_fkey;
ALTER TABLE public.dm_privacy_settings
  ADD CONSTRAINT dm_privacy_settings_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE public.dm_blocks
  DROP CONSTRAINT IF EXISTS dm_blocks_blocker_id_fkey,
  DROP CONSTRAINT IF EXISTS dm_blocks_blocked_id_fkey;
ALTER TABLE public.dm_blocks
  ADD CONSTRAINT dm_blocks_blocker_id_fkey
  FOREIGN KEY (blocker_id) REFERENCES auth.users(id) ON DELETE CASCADE,
  ADD CONSTRAINT dm_blocks_blocked_id_fkey
  FOREIGN KEY (blocked_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE public.dm_threads
  ADD COLUMN IF NOT EXISTS low_deleted boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS high_deleted boolean NOT NULL DEFAULT false;

ALTER TABLE public.dm_threads
  ALTER COLUMN participant_low_id DROP NOT NULL,
  ALTER COLUMN participant_high_id DROP NOT NULL,
  ALTER COLUMN initiator_id DROP NOT NULL,
  ALTER COLUMN recipient_id DROP NOT NULL;

ALTER TABLE public.dm_threads
  DROP CONSTRAINT IF EXISTS chk_dm_threads_canonical_order,
  DROP CONSTRAINT IF EXISTS chk_dm_threads_roles,
  DROP CONSTRAINT IF EXISTS dm_threads_participant_low_id_fkey,
  DROP CONSTRAINT IF EXISTS dm_threads_participant_high_id_fkey,
  DROP CONSTRAINT IF EXISTS dm_threads_initiator_id_fkey,
  DROP CONSTRAINT IF EXISTS dm_threads_recipient_id_fkey,
  DROP CONSTRAINT IF EXISTS dm_threads_last_message_sender_id_fkey;

ALTER TABLE public.dm_threads
  ADD CONSTRAINT chk_dm_threads_canonical_order
    CHECK (participant_low_id IS NULL OR participant_high_id IS NULL OR participant_low_id < participant_high_id),
  ADD CONSTRAINT chk_dm_threads_roles
    CHECK (
      initiator_id IS NULL
      OR recipient_id IS NULL
      OR participant_low_id IS NULL
      OR participant_high_id IS NULL
      OR (
        (initiator_id = participant_low_id OR initiator_id = participant_high_id)
        AND (recipient_id = participant_low_id OR recipient_id = participant_high_id)
        AND initiator_id <> recipient_id
      )
    ),
  ADD CONSTRAINT dm_threads_participant_low_id_fkey
    FOREIGN KEY (participant_low_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD CONSTRAINT dm_threads_participant_high_id_fkey
    FOREIGN KEY (participant_high_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD CONSTRAINT dm_threads_initiator_id_fkey
    FOREIGN KEY (initiator_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD CONSTRAINT dm_threads_recipient_id_fkey
    FOREIGN KEY (recipient_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD CONSTRAINT dm_threads_last_message_sender_id_fkey
    FOREIGN KEY (last_message_sender_id) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.dm_messages
  ADD COLUMN IF NOT EXISTS sender_deleted boolean NOT NULL DEFAULT false;
ALTER TABLE public.dm_messages
  ALTER COLUMN sender_id DROP NOT NULL;
ALTER TABLE public.dm_messages
  DROP CONSTRAINT IF EXISTS dm_messages_sender_id_fkey;
ALTER TABLE public.dm_messages
  ADD CONSTRAINT dm_messages_sender_id_fkey
  FOREIGN KEY (sender_id) REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.dm_reports
  ADD COLUMN IF NOT EXISTS reporter_account_ref text,
  ADD COLUMN IF NOT EXISTS reported_account_ref text,
  ADD COLUMN IF NOT EXISTS retention_until timestamptz,
  ADD COLUMN IF NOT EXISTS legal_hold boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS legal_hold_reason text;
ALTER TABLE public.dm_reports
  ALTER COLUMN reporter_id DROP NOT NULL,
  ALTER COLUMN reported_user_id DROP NOT NULL;
ALTER TABLE public.dm_reports
  DROP CONSTRAINT IF EXISTS dm_reports_check,
  DROP CONSTRAINT IF EXISTS dm_reports_reporter_id_fkey,
  DROP CONSTRAINT IF EXISTS dm_reports_reported_user_id_fkey,
  DROP CONSTRAINT IF EXISTS dm_reports_reviewed_by_fkey;
ALTER TABLE public.dm_reports
  ADD CONSTRAINT dm_reports_check
    CHECK (reporter_id IS NULL OR reported_user_id IS NULL OR reporter_id <> reported_user_id),
  ADD CONSTRAINT dm_reports_reporter_id_fkey
    FOREIGN KEY (reporter_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD CONSTRAINT dm_reports_reported_user_id_fkey
    FOREIGN KEY (reported_user_id) REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD CONSTRAINT dm_reports_reviewed_by_fkey
    FOREIGN KEY (reviewed_by) REFERENCES auth.users(id) ON DELETE SET NULL;

-- Note: Keep uq_dm_reports_reporter_target non-partial so dm_submit_report's ON CONFLICT inference
-- remains intact; PostgreSQL's default NULLS DISTINCT still allows multiple anonymized NULL reporter_id rows.

-- 6. Prevent new DM sends or pushes to deleted threads/accounts
CREATE OR REPLACE FUNCTION public._dm_thread_has_deleted_participant(_thread_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.dm_threads t
    WHERE t.id = _thread_id
      AND (t.low_deleted = true OR t.high_deleted = true OR t.participant_low_id IS NULL OR t.participant_high_id IS NULL)
  );
$$;

REVOKE ALL ON FUNCTION public._dm_thread_has_deleted_participant(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._dm_thread_has_deleted_participant(uuid) TO service_role;

-- Update DM Realtime helper so deleting/revoked accounts lose Realtime access immediately while preserving 0036 pilot allowlist gating
CREATE OR REPLACE FUNCTION public._dm_realtime_can_select_thread(
  _thread_id uuid,
  _actor_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $function$
DECLARE
  _claims_raw text;
  _session_text text;
  _session_id uuid;
BEGIN
  IF _thread_id IS NULL OR _actor_id IS NULL OR auth.uid() IS NULL OR _actor_id <> auth.uid() THEN
    RETURN false;
  END IF;

  IF EXISTS (SELECT 1 FROM public.account_deletion_jobs j WHERE j.user_id = _actor_id) THEN
    RETURN false;
  END IF;

  IF to_regprocedure('public._dm_actor_pair_allowed(uuid,uuid)') IS NOT NULL THEN
    IF NOT public._dm_actor_pair_allowed(_actor_id, NULL::uuid) THEN
      RETURN false;
    END IF;
  ELSIF NOT public._dm_is_enabled_for_rls() THEN
    RETURN false;
  END IF;

  _claims_raw := NULLIF(pg_catalog.current_setting('request.jwt.claims', true), '');
  IF _claims_raw IS NULL THEN
    RETURN false;
  END IF;

  BEGIN
    _session_text := (_claims_raw::pg_catalog.jsonb) ->> 'session_id';
    IF _session_text IS NULL OR pg_catalog.btrim(_session_text) = '' THEN
      RETURN false;
    END IF;
    _session_id := _session_text::uuid;
  EXCEPTION WHEN OTHERS THEN
    RETURN false;
  END;

  IF NOT EXISTS (
    SELECT 1
    FROM auth.sessions s
    JOIN auth.users u ON u.id = s.user_id
    WHERE s.id = _session_id
      AND s.user_id = _actor_id
      AND (s.not_after IS NULL OR s.not_after > pg_catalog.now())
      AND u.deleted_at IS NULL
      AND (u.banned_until IS NULL OR u.banned_until <= pg_catalog.now())
  ) THEN
    RETURN false;
  END IF;

  IF to_regprocedure('public._dm_actor_pair_allowed(uuid,uuid)') IS NOT NULL THEN
    RETURN EXISTS (
      SELECT 1
      FROM public.dm_threads t
      WHERE t.id = _thread_id
        AND (_actor_id = t.participant_low_id OR _actor_id = t.participant_high_id)
        AND t.status <> 'blocked'
        AND (
          (t.participant_low_id IS NULL OR t.participant_high_id IS NULL)
          OR (
            public._dm_actor_pair_allowed(t.participant_low_id, t.participant_high_id)
            AND NOT public._dm_pair_is_blocked(t.participant_low_id, t.participant_high_id)
          )
        )
    );
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.dm_threads t
    WHERE t.id = _thread_id
      AND (_actor_id = t.participant_low_id OR _actor_id = t.participant_high_id)
      AND t.status <> 'blocked'
      AND (
        (t.participant_low_id IS NULL OR t.participant_high_id IS NULL)
        OR NOT public._dm_pair_is_blocked(t.participant_low_id, t.participant_high_id)
      )
  );
END;
$function$;

REVOKE ALL ON FUNCTION public._dm_realtime_can_select_thread(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._dm_realtime_can_select_thread(uuid, uuid) TO authenticated, service_role;

-- Update dm_send_message to reject deleted participants/threads cleanly while preserving all 0036 pilot, auto-accept & rate-limit rules
CREATE OR REPLACE FUNCTION public.dm_send_message(
  _actor_id uuid,
  _session_id uuid,
  _thread_id uuid,
  _body text,
  _trade_id uuid DEFAULT NULL::uuid,
  _client_msg_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _now timestamptz := pg_catalog.now();
  _clean_body text := pg_catalog.btrim(COALESCE(_body, ''));
  _thread public.dm_threads%ROWTYPE;
  _other_id uuid;
  _cfg public.dm_rate_limit_config%ROWTYPE;
  _existing_msg public.dm_messages%ROWTYPE;
  _msg_id uuid;
  _pending_msgs integer;
  _msg_min integer;
  _msg_day integer;
BEGIN
  _cfg := public._dm_require_enabled();
  PERFORM public._dm_require_active_session(_actor_id, _session_id);

  IF pg_catalog.char_length(_clean_body) < 1 OR pg_catalog.char_length(_body) > 1000 THEN
    RAISE EXCEPTION 'invalid_message_length';
  END IF;

  SELECT * INTO _thread FROM public.dm_threads t WHERE t.id = _thread_id;
  IF _thread.id IS NULL THEN
    RAISE EXCEPTION 'thread_not_found';
  END IF;

  IF COALESCE(_thread.low_deleted, false) OR COALESCE(_thread.high_deleted, false)
     OR _thread.participant_low_id IS NULL OR _thread.participant_high_id IS NULL THEN
    RAISE EXCEPTION 'messaging_unavailable';
  END IF;

  IF _actor_id NOT IN (_thread.participant_low_id, _thread.participant_high_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'dm_pair:' || _thread.participant_low_id::text || ':' || _thread.participant_high_id::text,
      0
    )
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('dm_sender:' || _actor_id::text, 0)
  );

  SELECT * INTO _thread FROM public.dm_threads t WHERE t.id = _thread_id FOR UPDATE;
  IF COALESCE(_thread.low_deleted, false) OR COALESCE(_thread.high_deleted, false)
     OR _thread.participant_low_id IS NULL OR _thread.participant_high_id IS NULL THEN
    RAISE EXCEPTION 'messaging_unavailable';
  END IF;

  _other_id := CASE
    WHEN _actor_id = _thread.participant_low_id THEN _thread.participant_high_id
    ELSE _thread.participant_low_id
  END;

  IF public._dm_pair_is_blocked(_actor_id, _other_id) OR _thread.status = 'blocked' THEN
    RAISE EXCEPTION 'messaging_unavailable';
  END IF;

  IF _client_msg_id IS NOT NULL THEN
    SELECT *
    INTO _existing_msg
    FROM public.dm_messages m
    WHERE m.thread_id = _thread.id
      AND m.sender_id = _actor_id
      AND m.client_msg_id = _client_msg_id;
    IF _existing_msg.id IS NOT NULL THEN
      RETURN pg_catalog.jsonb_build_object(
        'thread_id', _thread.id,
        'thread_status', _thread.status,
        'message_id', _existing_msg.id,
        'created_at', _existing_msg.created_at,
        'deduplicated', true
      );
    END IF;
  END IF;

  IF _trade_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.trades tr
      WHERE tr.id = _trade_id
        AND tr.shared = true
        AND tr.unpublished_at IS NULL
    ) THEN
      RAISE EXCEPTION 'invalid_trade_reference';
    END IF;
  END IF;

  IF _thread.status = 'rejected' THEN
    RAISE EXCEPTION 'request_rejected_cooldown';
  ELSIF _thread.status = 'pending' THEN
    IF _actor_id = _thread.recipient_id THEN
      UPDATE public.dm_threads
      SET status = 'accepted',
          accepted_at = _now,
          updated_at = _now
      WHERE id = _thread.id
      RETURNING * INTO _thread;
    ELSE
      SELECT pg_catalog.count(*)::integer
      INTO _pending_msgs
      FROM public.dm_messages m
      WHERE m.thread_id = _thread.id
        AND m.sender_id = _actor_id;
      IF _pending_msgs >= _cfg.pending_request_max_messages THEN
        RAISE EXCEPTION 'request_pending_limit';
      END IF;
    END IF;
  END IF;

  SELECT
    pg_catalog.count(*) FILTER (WHERE m.created_at > _now - interval '1 minute')::integer,
    pg_catalog.count(*) FILTER (WHERE m.created_at > _now - interval '24 hours')::integer
  INTO _msg_min, _msg_day
  FROM public.dm_messages m
  WHERE m.sender_id = _actor_id
    AND m.created_at > _now - interval '24 hours';

  IF _msg_min >= _cfg.max_messages_per_minute OR _msg_day >= _cfg.max_messages_per_day THEN
    RAISE EXCEPTION 'rate_limit_messages';
  END IF;

  INSERT INTO public.dm_messages (
    thread_id,
    sender_id,
    body,
    referenced_trade_id,
    client_msg_id,
    created_at
  )
  VALUES (
    _thread.id,
    _actor_id,
    _body,
    _trade_id,
    _client_msg_id,
    _now
  )
  RETURNING id INTO _msg_id;

  UPDATE public.dm_threads
  SET last_message_id = _msg_id,
      last_message_at = _now,
      last_message_sender_id = _actor_id,
      updated_at = _now,
      low_last_read_at = CASE WHEN _actor_id = _thread.participant_low_id THEN _now ELSE low_last_read_at END,
      high_last_read_at = CASE WHEN _actor_id = _thread.participant_high_id THEN _now ELSE high_last_read_at END
  WHERE id = _thread.id;

  RETURN pg_catalog.jsonb_build_object(
    'thread_id', _thread.id,
    'thread_status', _thread.status,
    'message_id', _msg_id,
    'created_at', _now,
    'deduplicated', false
  );
END;
$function$;

-- 7. Single-use Interactive Reauthentication Challenge + Atomic Execution RPCs
CREATE TABLE IF NOT EXISTS public.account_deletion_reauth_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  challenge_nonce text NOT NULL,
  auth_method text NOT NULL CHECK (auth_method IN ('password', 'email_otp', 'google_oauth')),
  initial_session_id uuid NOT NULL,
  initial_sign_in_at timestamptz,
  verified_at timestamptz,
  verified_session_id uuid,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.account_deletion_reauth_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.account_deletion_reauth_challenges FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.account_deletion_reauth_challenges TO service_role;

DROP POLICY IF EXISTS "account_deletion_reauth_challenges server only" ON public.account_deletion_reauth_challenges;
CREATE POLICY "account_deletion_reauth_challenges server only"
  ON public.account_deletion_reauth_challenges
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.account_deletion_issue_reauth_challenge(
  _actor_id uuid,
  _session_id uuid,
  _auth_method text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $function$
DECLARE
  _cfg public.account_retention_config%ROWTYPE;
  _now timestamptz := pg_catalog.clock_timestamp();
  _last_sign_in timestamptz;
  _banned_until timestamptz;
  _deleted_at timestamptz;
  _challenge_id uuid;
  _nonce text;
  _expires_at timestamptz := _now + interval '5 minutes';
BEGIN
  IF _auth_method NOT IN ('password', 'email_otp', 'google_oauth') THEN
    RAISE EXCEPTION 'invalid_reauth_method';
  END IF;

  SELECT * INTO _cfg FROM public.account_retention_config WHERE id = true;
  IF NOT FOUND OR NOT COALESCE(_cfg.deletion_enabled, false) THEN
    RAISE EXCEPTION 'account_deletion_disabled';
  END IF;

  IF _actor_id IS NULL OR _session_id IS NULL THEN
    RAISE EXCEPTION 'session_revoked';
  END IF;

  IF EXISTS (SELECT 1 FROM public.account_deletion_jobs j WHERE j.user_id = _actor_id) THEN
    RAISE EXCEPTION 'account_deletion_in_progress';
  END IF;

  SELECT u.last_sign_in_at, u.banned_until, u.deleted_at
  INTO _last_sign_in, _banned_until, _deleted_at
  FROM auth.sessions s
  JOIN auth.users u ON u.id = s.user_id
  WHERE s.id = _session_id
    AND s.user_id = _actor_id
    AND (s.not_after IS NULL OR s.not_after > _now);

  IF NOT FOUND OR _deleted_at IS NOT NULL OR (_banned_until IS NOT NULL AND _banned_until > _now) THEN
    RAISE EXCEPTION 'session_revoked';
  END IF;

  _nonce := pg_catalog.replace(pg_catalog.gen_random_uuid()::text || pg_catalog.gen_random_uuid()::text, '-', '');

  INSERT INTO public.account_deletion_reauth_challenges (
    user_id, challenge_nonce, auth_method, initial_session_id, initial_sign_in_at, expires_at, created_at
  ) VALUES (
    _actor_id, _nonce, _auth_method, _session_id, _last_sign_in, _expires_at, _now
  )
  RETURNING id INTO _challenge_id;

  RETURN pg_catalog.jsonb_build_object(
    'challenge_id', _challenge_id,
    'challenge_nonce', _nonce,
    'auth_method', _auth_method,
    'expires_at', _expires_at
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.account_deletion_issue_reauth_challenge(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_deletion_issue_reauth_challenge(uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.account_deletion_confirm_reauth_challenge(
  _actor_id uuid,
  _challenge_id uuid,
  _challenge_nonce text,
  _current_session_id uuid,
  _server_verified_credential boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $function$
DECLARE
  _now timestamptz := pg_catalog.clock_timestamp();
  _ch public.account_deletion_reauth_challenges%ROWTYPE;
  _sess_created timestamptz;
  _last_sign_in timestamptz;
  _banned_until timestamptz;
  _deleted_at timestamptz;
  _has_google boolean := false;
BEGIN
  IF _actor_id IS NULL OR _current_session_id IS NULL THEN
    RAISE EXCEPTION 'session_revoked';
  END IF;

  SELECT * INTO _ch
  FROM public.account_deletion_reauth_challenges
  WHERE id = _challenge_id AND user_id = _actor_id
  FOR UPDATE;

  IF NOT FOUND OR _ch.challenge_nonce <> COALESCE(_challenge_nonce, '') THEN
    RAISE EXCEPTION 'reauth_challenge_invalid';
  END IF;
  IF _ch.consumed_at IS NOT NULL THEN
    RAISE EXCEPTION 'reauth_challenge_consumed';
  END IF;
  IF _ch.expires_at <= _now THEN
    RAISE EXCEPTION 'reauth_challenge_expired';
  END IF;

  SELECT s.created_at, u.last_sign_in_at, u.banned_until, u.deleted_at
  INTO _sess_created, _last_sign_in, _banned_until, _deleted_at
  FROM auth.sessions s
  JOIN auth.users u ON u.id = s.user_id
  WHERE s.id = _current_session_id
    AND s.user_id = _actor_id
    AND (s.not_after IS NULL OR s.not_after > _now);

  IF _sess_created IS NULL OR _deleted_at IS NOT NULL OR (_banned_until IS NOT NULL AND _banned_until > _now) THEN
    RAISE EXCEPTION 'session_revoked';
  END IF;

  IF _ch.auth_method IN ('password', 'email_otp') THEN
    -- Must be verified server-side via Supabase password/OTP verification endpoint BEFORE calling confirm RPC
    IF NOT COALESCE(_server_verified_credential, false) THEN
      RAISE EXCEPTION 'recent_auth_required';
    END IF;
  ELSIF _ch.auth_method = 'google_oauth' THEN
    -- Google OAuth interactive confirmation:
    -- Requires a genuinely NEW OAuth session (`auth.mfa_amr_claims` 'oauth') and sign-in strictly AFTER challenge issuance
    -- (never existing/stale session reuse, silent refresh, or non-OAuth credential login),
    -- AND a verified Google identity on the account.
    SELECT EXISTS (
      SELECT 1 FROM auth.identities i
      WHERE i.user_id = _actor_id AND i.provider = 'google'
    ) INTO _has_google;
    IF NOT _has_google THEN
      RAISE EXCEPTION 'google_identity_required';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM auth.mfa_amr_claims amr
      WHERE amr.session_id = _current_session_id
        AND amr.authentication_method = 'oauth'
        AND amr.created_at > _ch.created_at
    ) THEN
      RAISE EXCEPTION 'recent_auth_required';
    END IF;
    IF _current_session_id = _ch.initial_session_id
       OR _sess_created <= _ch.created_at
       OR _last_sign_in IS NULL
       OR _last_sign_in <= _ch.created_at
       OR (_ch.initial_sign_in_at IS NOT NULL AND _last_sign_in <= _ch.initial_sign_in_at) THEN
      RAISE EXCEPTION 'recent_auth_required';
    END IF;
  END IF;

  UPDATE public.account_deletion_reauth_challenges
  SET verified_at = _now,
      verified_session_id = _current_session_id
  WHERE id = _ch.id;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'challenge_id', _ch.id,
    'auth_method', _ch.auth_method,
    'verified_at', _now
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.account_deletion_confirm_reauth_challenge(uuid, uuid, text, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_deletion_confirm_reauth_challenge(uuid, uuid, text, uuid, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.account_get_deletion_preview(_actor_id uuid, _session_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $function$
DECLARE
  _prof public.profiles%ROWTYPE;
  _now timestamptz := pg_catalog.now();
  _cfg public.account_retention_config%ROWTYPE;
  _sub_active boolean := false;
  _private_trades integer := 0;
  _shared_trades integer := 0;
  _pending_reminders integer := 0;
  _payment_count integer := 0;
  _report_count integer := 0;
BEGIN
  IF _actor_id IS NULL OR _session_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM auth.sessions s
    WHERE s.id = _session_id
      AND s.user_id = _actor_id
      AND (s.not_after IS NULL OR s.not_after > _now)
  ) THEN
    RAISE EXCEPTION 'session_revoked';
  END IF;

  SELECT * INTO _cfg FROM public.account_retention_config WHERE id = true;
  SELECT * INTO _prof FROM public.profiles WHERE id = _actor_id;

  _sub_active := _prof.subscription_expires_at IS NOT NULL AND _prof.subscription_expires_at > _now;

  SELECT COUNT(*) FILTER (WHERE shared = false), COUNT(*) FILTER (WHERE shared = true)
  INTO _private_trades, _shared_trades
  FROM public.trades
  WHERE user_id = _actor_id;

  SELECT
    (SELECT COUNT(*) FROM public.scan_alerts WHERE user_id = _actor_id AND status IN ('pending', 'scheduled', 'processing')) +
    (SELECT COUNT(*) FROM public.community_outcome_reminders WHERE user_id = _actor_id AND status IN ('pending', 'processing'))
  INTO _pending_reminders;

  SELECT COUNT(*) INTO _payment_count FROM public.payment_intents WHERE user_id = _actor_id;
  SELECT COUNT(*) INTO _report_count FROM public.dm_reports WHERE reporter_id = _actor_id OR reported_user_id = _actor_id;

  RETURN pg_catalog.jsonb_build_object(
    'deletion_enabled', COALESCE(_cfg.deletion_enabled, false),
    'subscription_active', _sub_active,
    'subscription_plan', _prof.subscription_plan,
    'subscription_expires_at', _prof.subscription_expires_at,
    'subscription_credits', COALESCE(_prof.subscription_credits, 0),
    'purchased_credits', COALESCE(_prof.purchased_credits, 0),
    'wallet_credits', COALESCE(_prof.credits, 0),
    'private_trades_to_delete', COALESCE(_private_trades, 0),
    'shared_trades_to_anonymize', COALESCE(_shared_trades, 0),
    'pending_reminders_to_cancel', COALESCE(_pending_reminders, 0),
    'financial_records_preserved', COALESCE(_payment_count, 0),
    'moderation_reports_preserved', COALESCE(_report_count, 0),
    'accounting_retention_days', _cfg.accounting_retention_days,
    'abuse_evidence_retention_days', _cfg.abuse_evidence_retention_days
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.account_get_deletion_preview(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_get_deletion_preview(uuid, uuid) TO service_role;

-- Shared internal scrub routine reused by both self-service deletion and verified admin manual fulfillment
CREATE OR REPLACE FUNCTION public._account_delete_scrub_user_data(
  _actor_id uuid,
  _fulfillment_mode text DEFAULT 'self_service',
  _manual_reason text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, storage
AS $function$
DECLARE
  _cfg public.account_retention_config%ROWTYPE;
  _now timestamptz := pg_catalog.clock_timestamp();
  _pending_payout_ngn bigint := 0;
  _pending_affiliate_ngn bigint := 0;
  _existing_job public.account_deletion_jobs%ROWTYPE;
  _prof public.profiles%ROWTYPE;
  _opaque_ref text;
  _acct_ret_until timestamptz := NULL;
  _abuse_ret_until timestamptz := NULL;
  _storage_paths jsonb := '[]'::jsonb;
  _snapshot jsonb := '{}'::jsonb;
BEGIN
  IF _actor_id IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('acct_delete:' || _actor_id::text, 0)
  );

  SELECT * INTO _existing_job FROM public.account_deletion_jobs WHERE user_id = _actor_id FOR UPDATE;
  IF FOUND THEN
    IF _existing_job.status = 'completed' THEN
      RETURN pg_catalog.jsonb_build_object(
        'ok', true,
        'idempotent', true,
        'status', _existing_job.status,
        'storage_paths', '[]'::jsonb,
        'deleted_account_ref', _existing_job.deleted_account_ref,
        'entitlement_snapshot', _existing_job.entitlement_snapshot
      );
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'ok', true,
      'idempotent', true,
      'recover', true,
      'status', _existing_job.status,
      'storage_paths', CASE WHEN _existing_job.storage_cleaned_at IS NULL THEN _existing_job.storage_paths ELSE '[]'::jsonb END,
      'storage_cleaned', (_existing_job.storage_cleaned_at IS NOT NULL),
      'auth_deleted', (_existing_job.auth_deleted_at IS NOT NULL),
      'deleted_account_ref', _existing_job.deleted_account_ref,
      'entitlement_snapshot', _existing_job.entitlement_snapshot
    );
  END IF;

  SELECT * INTO _cfg FROM public.account_retention_config WHERE id = true;
  _opaque_ref := 'del_' || pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(_actor_id::text || ':' || _now::text, 'UTF8')), 'hex');
  IF _cfg.accounting_retention_days IS NOT NULL THEN
    _acct_ret_until := _now + pg_catalog.make_interval(days => _cfg.accounting_retention_days);
  END IF;
  IF _cfg.abuse_evidence_retention_days IS NOT NULL THEN
    _abuse_ret_until := _now + pg_catalog.make_interval(days => _cfg.abuse_evidence_retention_days);
  END IF;

  SELECT * INTO _prof FROM public.profiles WHERE id = _actor_id FOR UPDATE;

  SELECT COALESCE(SUM(cp.amount_ngn), 0)
  INTO _pending_payout_ngn
  FROM public.creator_payouts cp
  WHERE cp.user_id = _actor_id AND cp.status = 'pending';

  SELECT COALESCE(SUM(ac.commission_amount_ngn), 0)
  INTO _pending_affiliate_ngn
  FROM public.affiliate_commissions ac
  JOIN public.affiliate_profiles ap ON ap.id = ac.affiliate_id
  WHERE ap.user_id = _actor_id AND ac.status IN ('pending_review', 'approved');

  _snapshot := pg_catalog.jsonb_build_object(
    'fulfillment_mode', COALESCE(_fulfillment_mode, 'self_service'),
    'manual_reason', NULLIF(pg_catalog.left(COALESCE(_manual_reason, ''), 200), ''),
    'subscription_active', (_prof.subscription_expires_at IS NOT NULL AND _prof.subscription_expires_at > _now),
    'subscription_plan', _prof.subscription_plan,
    'subscription_expires_at', _prof.subscription_expires_at,
    'subscription_credits', COALESCE(_prof.subscription_credits, 0),
    'purchased_credits', COALESCE(_prof.purchased_credits, 0),
    'credits', COALESCE(_prof.credits, 0),
    'cash_ngn', COALESCE(_prof.cash_ngn, 0),
    'wallet_usd', COALESCE(_prof.wallet_usd, 0),
    'creator_earnings_ngn', COALESCE(_prof.creator_earnings_ngn, 0),
    'pending_creator_payouts_ngn', COALESCE(_pending_payout_ngn, 0),
    'pending_affiliate_commissions_ngn', COALESCE(_pending_affiliate_ngn, 0),
    'accounting_retention_days', _cfg.accounting_retention_days,
    'abuse_evidence_retention_days', _cfg.abuse_evidence_retention_days
  );

  -- Collect storage paths from user trades, pending/queued scan_jobs, non-http avatar, AND user-owned chart-uploads folder
  SELECT COALESCE(pg_catalog.jsonb_agg(DISTINCT p), '[]'::jsonb)
  INTO _storage_paths
  FROM (
    SELECT t.image_url AS p FROM public.trades t WHERE t.user_id = _actor_id AND t.image_url IS NOT NULL AND t.image_url NOT LIKE 'http%'
    UNION ALL
    SELECT t.settlement_proof_path AS p FROM public.trades t WHERE t.user_id = _actor_id AND t.settlement_proof_path IS NOT NULL AND t.settlement_proof_path NOT LIKE 'http%'
    UNION ALL
    SELECT t.trigger_proof_path AS p FROM public.trades t WHERE t.user_id = _actor_id AND t.trigger_proof_path IS NOT NULL AND t.trigger_proof_path NOT LIKE 'http%'
    UNION ALL
    SELECT (j.input ->> 'image_path') AS p FROM public.scan_jobs j WHERE j.user_id = _actor_id AND (j.input ->> 'image_path') IS NOT NULL AND (j.input ->> 'image_path') NOT LIKE 'http%'
    UNION ALL
    SELECT _prof.avatar_url AS p WHERE _prof.avatar_url IS NOT NULL AND _prof.avatar_url NOT LIKE 'http%'
    UNION ALL
    SELECT o.name AS p FROM storage.objects o WHERE o.bucket_id = 'chart-uploads' AND (storage.foldername(o.name))[1] = _actor_id::text
  ) paths;

  INSERT INTO public.account_deletion_jobs (
    user_id, deleted_account_ref, status, requested_at, storage_paths, entitlement_snapshot
  ) VALUES (
    _actor_id, _opaque_ref, 'storage_cleanup', _now, _storage_paths, _snapshot
  );

  -- 1. Cancel pending reminders (scan alerts + community outcome reminders)
  UPDATE public.scan_alerts
  SET status = 'cancelled', dismissed = true, cancelled_reason = 'account_deleted', updated_at = _now
  WHERE user_id = _actor_id AND status IN ('pending', 'scheduled', 'processing');

  UPDATE public.community_outcome_reminders
  SET status = 'cancelled', dismissed = true, cancelled_reason = 'account_deleted', updated_at = _now
  WHERE user_id = _actor_id AND status IN ('pending', 'processing');

  -- 2. Revoke push tokens, Web Push subscriptions, roles, admin step-up sessions, and operational caches
  UPDATE public.native_push_devices
  SET is_active = false,
      notifications_enabled = false,
      marketing_push_enabled = false,
      fcm_token = 'deleted:' || id::text,
      signed_out_at = _now,
      invalidated_reason = 'account_deleted',
      updated_at = _now
  WHERE user_id = _actor_id;

  DELETE FROM public.push_subscriptions WHERE user_id = _actor_id;
  DELETE FROM public.admin_stepup_sessions WHERE user_id = _actor_id;
  DELETE FROM public.admin_pins WHERE user_id = _actor_id;
  DELETE FROM public.user_roles WHERE user_id = _actor_id;
  DELETE FROM public.follows WHERE follower_id = _actor_id OR following_id = _actor_id;
  DELETE FROM public.trade_comments WHERE user_id = _actor_id;
  DELETE FROM public.trade_likes WHERE user_id = _actor_id;
  DELETE FROM public.notifications WHERE user_id = _actor_id;
  UPDATE public.notifications SET actor_id = NULL WHERE actor_id = _actor_id;
  DELETE FROM public.scan_analysis_cache WHERE user_id = _actor_id;
  DELETE FROM public.scan_jobs WHERE user_id = _actor_id;
  DELETE FROM public.scan_log WHERE user_id = _actor_id;
  DELETE FROM public.trading_accounts WHERE user_id = _actor_id;
  DELETE FROM public.engagement_push_log WHERE user_id = _actor_id;

  -- 3. Remove unshared private trades and anonymize shared community trades (scrub personal notes, broker/position state, and proofs while keeping track-record totals intact)
  DELETE FROM public.trades WHERE user_id = _actor_id AND shared = false;
  UPDATE public.trades
  SET user_id = NULL,
      account_id = NULL,
      note = NULL,
      manual_note = NULL,
      settlement_note = NULL,
      trigger_note = NULL,
      prop_firm_notes = NULL,
      open_position = NULL,
      detected_position = NULL,
      image_url = NULL,
      settlement_proof_path = NULL,
      trigger_proof_path = NULL,
      outcome_reported_by = CASE WHEN outcome_reported_by = _actor_id THEN NULL ELSE outcome_reported_by END
  WHERE user_id = _actor_id AND shared = true;

  -- 4. Preserve accounting/payment/payout/affiliate commission records detached from PII
  UPDATE public.payment_intents
  SET user_id = NULL,
      deleted_account_ref = _opaque_ref,
      assessment_year = COALESCE(assessment_year, EXTRACT(YEAR FROM (created_at AT TIME ZONE 'UTC'))::integer),
      retention_until = CASE WHEN COALESCE(legal_hold, false) THEN NULL ELSE COALESCE(retention_until, _acct_ret_until) END
  WHERE user_id = _actor_id;

  UPDATE public.credit_transactions
  SET user_id = NULL,
      deleted_account_ref = _opaque_ref,
      assessment_year = COALESCE(assessment_year, EXTRACT(YEAR FROM (created_at AT TIME ZONE 'UTC'))::integer),
      retention_until = CASE WHEN COALESCE(legal_hold, false) THEN NULL ELSE COALESCE(retention_until, _acct_ret_until) END
  WHERE user_id = _actor_id;

  UPDATE public.creator_payouts
  SET user_id = NULL,
      deleted_account_ref = _opaque_ref,
      assessment_year = COALESCE(assessment_year, EXTRACT(YEAR FROM (requested_at AT TIME ZONE 'UTC'))::integer),
      payout_details = CASE WHEN status IN ('paid', 'rejected') THEN 'REDACTED_SETTLED' ELSE payout_details END,
      retention_until = CASE WHEN status = 'pending' OR COALESCE(legal_hold, false) THEN NULL ELSE COALESCE(retention_until, _acct_ret_until) END
  WHERE user_id = _actor_id;

  UPDATE public.affiliate_commissions ac
  SET affiliate_id = NULL,
      deleted_account_ref = _opaque_ref,
      assessment_year = COALESCE(ac.assessment_year, EXTRACT(YEAR FROM (ac.created_at AT TIME ZONE 'UTC'))::integer),
      retention_until = CASE WHEN ac.status IN ('pending_review', 'approved') OR COALESCE(ac.legal_hold, false) THEN NULL ELSE COALESCE(ac.retention_until, _acct_ret_until) END
  FROM public.affiliate_profiles ap
  WHERE ac.affiliate_id = ap.id AND ap.user_id = _actor_id;

  DELETE FROM public.affiliate_profiles WHERE user_id = _actor_id;

  -- 5. Preserve remaining participants' DM thread history anonymized + detach deleted side; preserve abuse reports
  -- Also clean up any pending/deferred 0037 push dispatches for both deleted recipient AND deleted sender
  UPDATE public.dm_threads
  SET low_deleted = CASE WHEN participant_low_id = _actor_id THEN true ELSE low_deleted END,
      high_deleted = CASE WHEN participant_high_id = _actor_id THEN true ELSE high_deleted END,
      participant_low_id = CASE WHEN participant_low_id = _actor_id THEN NULL ELSE participant_low_id END,
      participant_high_id = CASE WHEN participant_high_id = _actor_id THEN NULL ELSE participant_high_id END,
      initiator_id = CASE WHEN initiator_id = _actor_id THEN NULL ELSE initiator_id END,
      recipient_id = CASE WHEN recipient_id = _actor_id THEN NULL ELSE recipient_id END,
      last_message_sender_id = CASE WHEN last_message_sender_id = _actor_id THEN NULL ELSE last_message_sender_id END,
      updated_at = _now
  WHERE participant_low_id = _actor_id OR participant_high_id = _actor_id;

  UPDATE public.dm_messages
  SET sender_id = NULL,
      sender_deleted = true
  WHERE sender_id = _actor_id;

  UPDATE public.dm_reports
  SET reporter_id = CASE WHEN reporter_id = _actor_id THEN NULL ELSE reporter_id END,
      reporter_account_ref = CASE WHEN reporter_id = _actor_id THEN _opaque_ref ELSE reporter_account_ref END,
      reported_user_id = CASE WHEN reported_user_id = _actor_id THEN NULL ELSE reported_user_id END,
      reported_account_ref = CASE WHEN reported_user_id = _actor_id THEN _opaque_ref ELSE reported_account_ref END,
      reviewed_by = CASE WHEN reviewed_by = _actor_id THEN NULL ELSE reviewed_by END,
      retention_until = CASE
        WHEN COALESCE(legal_hold, false) OR status IN ('pending', 'reviewing') THEN NULL
        ELSE COALESCE(retention_until, _abuse_ret_until)
      END
  WHERE reporter_id = _actor_id OR reported_user_id = _actor_id OR reviewed_by = _actor_id;

  DELETE FROM public.dm_blocks WHERE blocker_id = _actor_id OR blocked_id = _actor_id;
  DELETE FROM public.dm_privacy_settings WHERE user_id = _actor_id;
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'dm_push_dispatches'
      AND column_name = 'pending_sender_id'
  ) THEN
    EXECUTE 'DELETE FROM public.dm_push_dispatches WHERE recipient_id = $1 OR pending_sender_id = $1' USING _actor_id;
  ELSE
    DELETE FROM public.dm_push_dispatches WHERE recipient_id = _actor_id;
  END IF;

  DELETE FROM public.dm_messages m
  USING public.dm_threads t
  WHERE m.thread_id = t.id
    AND t.low_deleted = true AND t.high_deleted = true
    AND NOT EXISTS (SELECT 1 FROM public.dm_reports r WHERE r.thread_id = t.id);

  DELETE FROM public.dm_threads t
  WHERE t.low_deleted = true AND t.high_deleted = true
    AND NOT EXISTS (SELECT 1 FROM public.dm_reports r WHERE r.thread_id = t.id);

  -- 6. Scrub profile PII immediately, ban auth user, and revoke all auth sessions so previously issued JWTs cannot continue acting
  UPDATE public.profiles
  SET handle = 'deleted_' || pg_catalog.left(pg_catalog.replace(_actor_id::text, '-', ''), 12),
      display_name = 'Deleted Trader',
      avatar_url = NULL,
      credits = 0,
      purchased_credits = 0,
      subscription_credits = 0,
      subscription_plan = NULL,
      subscription_expires_at = NULL,
      subscription_next_refill_at = NULL,
      account_size = NULL,
      current_balance = NULL,
      prop_firm_name = NULL,
      auto_post_enabled = false,
      auto_scan_reminders = false,
      community_outcome_reminders = false,
      subscription_notifications = false,
      marketing_opt_out = true,
      marketing_opt_out_at = _now
  WHERE id = _actor_id;

  UPDATE auth.users
  SET banned_until = _now + interval '100 years',
      updated_at = _now
  WHERE id = _actor_id;

  DELETE FROM auth.sessions WHERE user_id = _actor_id;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'status', 'storage_cleanup',
    'storage_paths', _storage_paths,
    'storage_cleaned', false,
    'auth_deleted', false,
    'deleted_account_ref', _opaque_ref,
    'entitlement_snapshot', _snapshot
  );
END;
$function$;

REVOKE ALL ON FUNCTION public._account_delete_scrub_user_data(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._account_delete_scrub_user_data(uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.account_delete_prepare_and_scrub(
  _actor_id uuid,
  _session_id uuid,
  _confirmation_text text,
  _challenge_id uuid,
  _challenge_nonce text,
  _reauth_max_age_seconds integer DEFAULT 900
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $function$
DECLARE
  _cfg public.account_retention_config%ROWTYPE;
  _now timestamptz := pg_catalog.clock_timestamp();
  _sess_created timestamptz;
  _last_sign_in timestamptz;
  _banned_until timestamptz;
  _deleted_at timestamptz;
  _ch public.account_deletion_reauth_challenges%ROWTYPE;
  _existing_job public.account_deletion_jobs%ROWTYPE;
BEGIN
  SELECT * INTO _cfg FROM public.account_retention_config WHERE id = true;
  IF NOT FOUND OR NOT COALESCE(_cfg.deletion_enabled, false) THEN
    RAISE EXCEPTION 'account_deletion_disabled';
  END IF;

  IF _actor_id IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;

  IF pg_catalog.upper(pg_catalog.btrim(COALESCE(_confirmation_text, ''))) <> 'DELETE MY ACCOUNT' THEN
    RAISE EXCEPTION 'confirmation_required';
  END IF;

  -- Check idempotency before session check so retries return clean job status
  SELECT * INTO _existing_job FROM public.account_deletion_jobs WHERE user_id = _actor_id;
  IF FOUND THEN
    RETURN public._account_delete_scrub_user_data(_actor_id, 'self_service', NULL);
  END IF;

  IF _session_id IS NULL THEN
    RAISE EXCEPTION 'session_revoked';
  END IF;

  SELECT s.created_at, u.last_sign_in_at, u.banned_until, u.deleted_at
  INTO _sess_created, _last_sign_in, _banned_until, _deleted_at
  FROM auth.sessions s
  JOIN auth.users u ON u.id = s.user_id
  WHERE s.id = _session_id
    AND s.user_id = _actor_id
    AND (s.not_after IS NULL OR s.not_after > _now);

  IF _sess_created IS NULL OR _deleted_at IS NOT NULL OR (_banned_until IS NOT NULL AND _banned_until > _now) THEN
    RAISE EXCEPTION 'session_revoked';
  END IF;

  IF _challenge_id IS NULL OR NULLIF(pg_catalog.btrim(COALESCE(_challenge_nonce, '')), '') IS NULL THEN
    RAISE EXCEPTION 'recent_auth_required';
  END IF;

  SELECT * INTO _ch
  FROM public.account_deletion_reauth_challenges
  WHERE id = _challenge_id AND user_id = _actor_id
  FOR UPDATE;

  IF NOT FOUND
     OR _ch.challenge_nonce <> _challenge_nonce
     OR _ch.consumed_at IS NOT NULL
     OR _ch.verified_at IS NULL
     OR _ch.verified_session_id IS DISTINCT FROM _session_id
     OR _ch.expires_at <= _now THEN
    RAISE EXCEPTION 'recent_auth_required';
  END IF;

  IF _reauth_max_age_seconds > 0 THEN
    IF _ch.verified_at < (_now - pg_catalog.make_interval(secs => _reauth_max_age_seconds))
       OR _sess_created < (_now - pg_catalog.make_interval(secs => _reauth_max_age_seconds)) THEN
      RAISE EXCEPTION 'recent_auth_required';
    END IF;
    IF _ch.auth_method = 'google_oauth'
       AND (
         _last_sign_in IS NULL
         OR _last_sign_in < (_now - pg_catalog.make_interval(secs => _reauth_max_age_seconds))
         OR NOT EXISTS (
           SELECT 1 FROM auth.mfa_amr_claims amr
           WHERE amr.session_id = _session_id
             AND amr.authentication_method = 'oauth'
             AND amr.created_at > _ch.created_at
         )
       ) THEN
      RAISE EXCEPTION 'recent_auth_required';
    END IF;
  END IF;

  UPDATE public.account_deletion_reauth_challenges
  SET consumed_at = _now
  WHERE id = _ch.id;

  RETURN public._account_delete_scrub_user_data(_actor_id, 'self_service', NULL);
END;
$function$;

REVOKE ALL ON FUNCTION public.account_delete_prepare_and_scrub(uuid, uuid, text, uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_delete_prepare_and_scrub(uuid, uuid, text, uuid, text, integer) TO service_role;

-- Fail-closed admin manual deletion preparation (both manual_deletion_enabled and ACCOUNT_MANUAL_DELETION_ENABLED stay false/unset until authorized)
CREATE OR REPLACE FUNCTION public.admin_manual_prepare_and_scrub(
  _actor_admin_id uuid,
  _target_user_id uuid,
  _reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $function$
DECLARE
  _cfg public.account_retention_config%ROWTYPE;
  _clean_reason text := pg_catalog.btrim(COALESCE(_reason, ''));
BEGIN
  IF _actor_admin_id IS NULL OR NOT public.has_role(_actor_admin_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO _cfg FROM public.account_retention_config WHERE id = true;
  IF NOT FOUND OR NOT COALESCE(_cfg.manual_deletion_enabled, false) THEN
    RAISE EXCEPTION 'manual_deletion_disabled';
  END IF;

  IF _target_user_id IS NULL THEN
    RAISE EXCEPTION 'target_user_required';
  END IF;

  IF _actor_admin_id = _target_user_id THEN
    RAISE EXCEPTION 'cannot_self_delete_via_admin';
  END IF;

  IF public.has_role(_target_user_id, 'admin') THEN
    RAISE EXCEPTION 'cannot_delete_admin_account';
  END IF;

  IF pg_catalog.char_length(_clean_reason) < 5 THEN
    RAISE EXCEPTION 'manual_deletion_reason_required';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = _target_user_id)
     AND NOT EXISTS (SELECT 1 FROM public.account_deletion_jobs j WHERE j.user_id = _target_user_id) THEN
    RAISE EXCEPTION 'target_user_not_found';
  END IF;

  RETURN public._account_delete_scrub_user_data(_target_user_id, 'manual_support', _clean_reason);
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_manual_prepare_and_scrub(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_manual_prepare_and_scrub(uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.account_delete_mark_stage(
  _user_id uuid,
  _status text,
  _storage_cleaned boolean DEFAULT false,
  _auth_deleted boolean DEFAULT false,
  _error_text text DEFAULT NULL::text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  _now timestamptz := pg_catalog.now();
BEGIN
  UPDATE public.account_deletion_jobs
  SET status = _status,
      storage_cleaned_at = CASE WHEN _storage_cleaned THEN COALESCE(storage_cleaned_at, _now) ELSE storage_cleaned_at END,
      auth_deleted_at = CASE WHEN _auth_deleted THEN COALESCE(auth_deleted_at, _now) ELSE auth_deleted_at END,
      completed_at = CASE WHEN _status = 'completed' THEN COALESCE(completed_at, _now) ELSE completed_at END,
      last_error = NULLIF(pg_catalog.left(COALESCE(_error_text, ''), 500), ''),
      attempt_count = attempt_count + 1,
      updated_at = _now
  WHERE user_id = _user_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.account_delete_mark_stage(uuid, text, boolean, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_delete_mark_stage(uuid, text, boolean, boolean, text) TO service_role;

-- 8. Authorized server/admin recovery RPCs (work even after customer auth sessions are revoked)
CREATE OR REPLACE FUNCTION public.admin_list_account_deletion_jobs(
  _actor_user_id uuid,
  _status text DEFAULT NULL::text
)
RETURNS TABLE(
  user_id uuid,
  deleted_account_ref text,
  status text,
  requested_at timestamptz,
  completed_at timestamptz,
  storage_cleaned_at timestamptz,
  auth_deleted_at timestamptz,
  last_error text,
  attempt_count integer,
  updated_at timestamptz,
  entitlement_snapshot jsonb
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF _actor_user_id IS NULL OR NOT public.has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  RETURN QUERY
    SELECT j.user_id,
           j.deleted_account_ref,
           j.status,
           j.requested_at,
           j.completed_at,
           j.storage_cleaned_at,
           j.auth_deleted_at,
           j.last_error,
           j.attempt_count,
           j.updated_at,
           j.entitlement_snapshot
    FROM public.account_deletion_jobs j
    WHERE _status IS NULL OR _status = '' OR j.status = _status
    ORDER BY j.updated_at DESC
    LIMIT 100;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_list_account_deletion_jobs(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_account_deletion_jobs(uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_get_account_deletion_job(
  _actor_user_id uuid,
  _target_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  _job public.account_deletion_jobs%ROWTYPE;
BEGIN
  IF _actor_user_id IS NULL OR NOT public.has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO _job FROM public.account_deletion_jobs WHERE user_id = _target_user_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'user_id', _job.user_id,
    'deleted_account_ref', _job.deleted_account_ref,
    'status', _job.status,
    'storage_paths', CASE WHEN _job.storage_cleaned_at IS NULL THEN _job.storage_paths ELSE '[]'::jsonb END,
    'storage_cleaned', (_job.storage_cleaned_at IS NOT NULL),
    'auth_deleted', (_job.auth_deleted_at IS NOT NULL),
    'entitlement_snapshot', _job.entitlement_snapshot,
    'last_error', _job.last_error,
    'attempt_count', _job.attempt_count
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_get_account_deletion_job(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_account_deletion_job(uuid, uuid) TO service_role;
