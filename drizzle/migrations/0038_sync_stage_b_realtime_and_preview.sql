-- Final Stage B Candidate Migration 0038 — Sync DM Realtime Deletion Guard & Enrich Deletion Preview
-- CANDIDATE MIGRATION ONLY — DO NOT apply to production without explicit owner approval.
-- Resolves fresh-install migration ordering where 0036_dm_restricted_pilot.sql runs after
-- 0035_account_deletion_and_retention.sql and re-creates _dm_realtime_can_select_thread without
-- Stage B deletion/revocation/anonymized-participant guards. Safe & idempotent on both fresh
-- filename-sorted installs (0033->0034->0035->0036->0037->0038) and existing production
-- (0033->0034->0036->0037->0035->0038), preserving 0036 and 0037 unmodified.

-- 1. Re-synchronize authoritative DM Realtime helper combining Stage B (0035) + Pilot (0036)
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

-- 2. Enrich deletion preview with customer balances & outstanding payout/affiliate obligations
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
  _pending_payout_ngn bigint := 0;
  _pending_affiliate_ngn bigint := 0;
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

  SELECT COALESCE(SUM(cp.amount_ngn), 0)
  INTO _pending_payout_ngn
  FROM public.creator_payouts cp
  WHERE cp.user_id = _actor_id AND cp.status = 'pending';

  SELECT COALESCE(SUM(ac.commission_amount_ngn), 0)
  INTO _pending_affiliate_ngn
  FROM public.affiliate_commissions ac
  JOIN public.affiliate_profiles ap ON ap.id = ac.affiliate_id
  WHERE ap.user_id = _actor_id AND ac.status IN ('pending_review', 'approved');

  RETURN pg_catalog.jsonb_build_object(
    'deletion_enabled', COALESCE(_cfg.deletion_enabled, false),
    'manual_deletion_enabled', COALESCE(_cfg.manual_deletion_enabled, false),
    'subscription_active', _sub_active,
    'subscription_plan', _prof.subscription_plan,
    'subscription_expires_at', _prof.subscription_expires_at,
    'subscription_credits', COALESCE(_prof.subscription_credits, 0),
    'purchased_credits', COALESCE(_prof.purchased_credits, 0),
    'wallet_credits', COALESCE(_prof.credits, 0),
    'cash_ngn', COALESCE(_prof.cash_ngn, 0),
    'wallet_usd', COALESCE(_prof.wallet_usd, 0),
    'creator_earnings_ngn', COALESCE(_prof.creator_earnings_ngn, 0),
    'pending_creator_payouts_ngn', COALESCE(_pending_payout_ngn, 0),
    'pending_affiliate_commissions_ngn', COALESCE(_pending_affiliate_ngn, 0),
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
