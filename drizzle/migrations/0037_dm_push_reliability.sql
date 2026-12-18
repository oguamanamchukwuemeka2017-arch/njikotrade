-- CE-09: Background Notification Reliability, Deferred Cooldown Recovery & Bounded Retries
-- Candidate migration only — DO NOT apply without owner deployment approval.
-- Preserves all existing pilot/global feature gates, master prompt data, and non-DM tables.

-- 1. Sanitized Web Push error telemetry columns (failure_count already exists)
ALTER TABLE public.push_subscriptions
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS last_failure_at timestamptz;

-- 2. Extend thread-scoped DM push dispatch ledger for deferred catch-up, endpoint-scoped retries,
--    abandoned claim recovery, and bounded retries (max 3 attempts within 24h TTL).
-- Pre-existing historical rows default to 'legacy' (never falsely labeled 'provider_accepted' or backfilled).
ALTER TABLE public.dm_push_dispatches
  ADD COLUMN IF NOT EXISTS delivery_status text NOT NULL DEFAULT 'legacy',
  ADD COLUMN IF NOT EXISTS active_claim_id uuid,
  ADD COLUMN IF NOT EXISTS active_message_id uuid,
  ADD COLUMN IF NOT EXISTS claim_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS pending_message_id uuid,
  ADD COLUMN IF NOT EXISTS pending_sender_id uuid,
  ADD COLUMN IF NOT EXISTS pending_created_at timestamptz,
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS retry_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS provider_accepted_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS provider_failed_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tracked_message_id uuid,
  ADD COLUMN IF NOT EXISTS accepted_native_device_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  ADD COLUMN IF NOT EXISTS accepted_web_sub_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  ADD COLUMN IF NOT EXISTS failed_native_device_ids uuid[],
  ADD COLUMN IF NOT EXISTS failed_web_sub_ids uuid[],
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS last_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'dm_push_dispatches_delivery_status_check'
      AND conrelid = 'public.dm_push_dispatches'::regclass
  ) THEN
    ALTER TABLE public.dm_push_dispatches
      ADD CONSTRAINT dm_push_dispatches_delivery_status_check
      CHECK (
        delivery_status IN (
          'legacy',
          'claimed',
          'provider_accepted',
          'partial_failure',
          'deferred',
          'retry_pending',
          'failed_permanent',
          'expired',
          'cancelled'
        )
      );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_dm_push_dispatches_due
  ON public.dm_push_dispatches (next_attempt_at, claim_expires_at)
  WHERE (
    pending_message_id IS NOT NULL
    AND next_attempt_at IS NOT NULL
    AND delivery_status IN ('deferred', 'retry_pending', 'partial_failure')
  )
  OR (
    delivery_status = 'claimed'
    AND claim_expires_at IS NOT NULL
  );

-- 3. Atomic push claim RPC with deferred unread cooldown tracking & concurrency lease protection
CREATE OR REPLACE FUNCTION public.dm_claim_push_notification(
  _thread_id uuid,
  _message_id uuid,
  _sender_id uuid,
  _cooldown_seconds integer DEFAULT 60
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  _cfg public.dm_rate_limit_config%ROWTYPE;
  _thread public.dm_threads%ROWTYPE;
  _msg_created_at timestamptz;
  _recipient_id uuid;
  _recipient_notify boolean;
  _recipient_read_at timestamptz;
  _existing public.dm_push_dispatches%ROWTYPE;
  _now timestamptz := pg_catalog.clock_timestamp();
  _safe_cooldown integer := LEAST(GREATEST(COALESCE(_cooldown_seconds, 60), 0), 300);
  _claim_id uuid;
  _recipient_has_read_prev boolean := false;
BEGIN
  IF _thread_id IS NULL OR _message_id IS NULL OR _sender_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'invalid_arguments');
  END IF;

  SELECT * INTO _cfg FROM public.dm_rate_limit_config WHERE id = true;
  IF NOT FOUND OR (
    NOT COALESCE(_cfg.messaging_enabled, false)
    AND NOT COALESCE(_cfg.pilot_enabled, false)
  ) THEN
    RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'messaging_disabled');
  END IF;

  SELECT *
  INTO _thread
  FROM public.dm_threads t
  WHERE t.id = _thread_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'thread_not_found');
  END IF;

  IF _sender_id = _thread.participant_low_id THEN
    _recipient_id := _thread.participant_high_id;
    _recipient_read_at := _thread.high_last_read_at;
  ELSIF _sender_id = _thread.participant_high_id THEN
    _recipient_id := _thread.participant_low_id;
    _recipient_read_at := _thread.low_last_read_at;
  ELSE
    RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'sender_not_participant');
  END IF;

  IF _recipient_id IS NULL OR _recipient_id = _sender_id THEN
    RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'self_recipient');
  END IF;

  IF NOT public._dm_actor_pair_allowed(_sender_id, _recipient_id) THEN
    RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'messaging_disabled');
  END IF;

  IF _thread.status NOT IN ('accepted', 'pending') THEN
    RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'thread_not_notifiable');
  END IF;

  IF public._dm_pair_is_blocked(_sender_id, _recipient_id) THEN
    RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'blocked');
  END IF;

  SELECT m.created_at
  INTO _msg_created_at
  FROM public.dm_messages m
  WHERE m.id = _message_id
    AND m.thread_id = _thread_id
    AND m.sender_id = _sender_id;

  IF _msg_created_at IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'message_not_found');
  END IF;

  IF _msg_created_at < _now - interval '24 hours' THEN
    RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'message_expired');
  END IF;

  IF _recipient_read_at IS NOT NULL AND _recipient_read_at >= _msg_created_at THEN
    RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'already_read');
  END IF;

  SELECT COALESCE(p.message_notifications_enabled, true)
  INTO _recipient_notify
  FROM public.dm_privacy_settings p
  WHERE p.user_id = _recipient_id;

  IF NOT COALESCE(_recipient_notify, true) THEN
    RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'notifications_disabled');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('dm_push:' || _recipient_id::text || ':' || _thread_id::text, 0)
  );

  SELECT *
  INTO _existing
  FROM public.dm_push_dispatches d
  WHERE d.recipient_id = _recipient_id
    AND d.thread_id = _thread_id
  FOR UPDATE;

  IF FOUND THEN
    IF _existing.last_message_id = _message_id
       OR _existing.active_message_id = _message_id
       OR _existing.pending_message_id = _message_id THEN
      RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'duplicate_message');
    END IF;

    -- Active in-flight claim on another message: queue this newer message as deferred
    IF _existing.delivery_status = 'claimed'
       AND _existing.claim_expires_at IS NOT NULL
       AND _existing.claim_expires_at > _now THEN
      UPDATE public.dm_push_dispatches
      SET pending_message_id = _message_id,
          pending_sender_id = _sender_id,
          pending_created_at = _msg_created_at,
          next_attempt_at = GREATEST(_existing.claim_expires_at, _now + pg_catalog.make_interval(secs => _safe_cooldown)),
          retry_count = 0,
          updated_at = _now
      WHERE recipient_id = _recipient_id
        AND thread_id = _thread_id;

      RETURN pg_catalog.jsonb_build_object(
        'should_notify', false,
        'reason', 'claim_in_progress_deferred',
        'deferred', true
      );
    END IF;

    _recipient_has_read_prev := (
      _recipient_read_at IS NOT NULL
      AND _recipient_read_at >= _existing.last_pushed_at
    );

    -- Preserve endpoint outcomes if an active cooldown window suppresses a newer unread message
    IF _existing.cooldown_until > _now
       AND NOT _recipient_has_read_prev
       AND _existing.delivery_status IN ('provider_accepted', 'partial_failure', 'deferred') THEN
      UPDATE public.dm_push_dispatches
      SET pending_message_id = _message_id,
          pending_sender_id = _sender_id,
          pending_created_at = _msg_created_at,
          delivery_status = CASE
            WHEN _existing.delivery_status = 'partial_failure' THEN 'partial_failure'
            ELSE 'deferred'
          END,
          next_attempt_at = _existing.cooldown_until,
          retry_count = 0,
          updated_at = _now
      WHERE recipient_id = _recipient_id
        AND thread_id = _thread_id;

      RETURN pg_catalog.jsonb_build_object(
        'should_notify', false,
        'reason', 'cooldown_active',
        'deferred', true,
        'next_attempt_at', _existing.cooldown_until
      );
    END IF;
  END IF;

  _claim_id := gen_random_uuid();

  INSERT INTO public.dm_push_dispatches (
    recipient_id,
    thread_id,
    last_message_id,
    last_pushed_at,
    cooldown_until,
    dispatch_count,
    delivery_status,
    active_claim_id,
    active_message_id,
    claim_expires_at,
    pending_message_id,
    pending_sender_id,
    pending_created_at,
    next_attempt_at,
    retry_count,
    provider_accepted_count,
    provider_failed_count,
    tracked_message_id,
    accepted_native_device_ids,
    accepted_web_sub_ids,
    failed_native_device_ids,
    failed_web_sub_ids,
    last_error,
    last_attempt_at,
    updated_at
  )
  VALUES (
    _recipient_id,
    _thread_id,
    _message_id,
    _now,
    _now + pg_catalog.make_interval(secs => _safe_cooldown),
    1,
    'claimed',
    _claim_id,
    _message_id,
    _now + interval '90 seconds',
    _message_id,
    _sender_id,
    _msg_created_at,
    NULL,
    0,
    0,
    0,
    _message_id,
    '{}'::uuid[],
    '{}'::uuid[],
    NULL,
    NULL,
    NULL,
    _now,
    _now
  )
  ON CONFLICT (recipient_id, thread_id) DO UPDATE
  SET active_claim_id = EXCLUDED.active_claim_id,
      active_message_id = EXCLUDED.active_message_id,
      claim_expires_at = EXCLUDED.claim_expires_at,
      delivery_status = 'claimed',
      pending_message_id = EXCLUDED.pending_message_id,
      pending_sender_id = EXCLUDED.pending_sender_id,
      pending_created_at = EXCLUDED.pending_created_at,
      next_attempt_at = NULL,
      retry_count = 0,
      tracked_message_id = EXCLUDED.tracked_message_id,
      accepted_native_device_ids = '{}'::uuid[],
      accepted_web_sub_ids = '{}'::uuid[],
      failed_native_device_ids = NULL,
      failed_web_sub_ids = NULL,
      last_error = NULL,
      last_attempt_at = _now,
      updated_at = _now;

  RETURN pg_catalog.jsonb_build_object(
    'should_notify', true,
    'claim_id', _claim_id,
    'recipient_id', _recipient_id,
    'thread_id', _thread_id,
    'message_id', _message_id,
    'thread_status', _thread.status,
    'cooldown_seconds', _safe_cooldown
  );
END;
$function$;

-- 4. Finalize provider dispatch outcomes with per-endpoint accepted & failed ID sets
-- Supports partial multi-endpoint tracking without resending to endpoints that already accepted.
CREATE OR REPLACE FUNCTION public.dm_finalize_push_dispatch(
  _recipient_id uuid,
  _thread_id uuid,
  _claim_id uuid,
  _accepted_count integer DEFAULT 0,
  _transient_failed_count integer DEFAULT 0,
  _permanent_failed_count integer DEFAULT 0,
  _last_error text DEFAULT NULL,
  _cooldown_seconds integer DEFAULT 60,
  _accepted_native_ids uuid[] DEFAULT '{}'::uuid[],
  _accepted_web_ids uuid[] DEFAULT '{}'::uuid[],
  _failed_native_ids uuid[] DEFAULT '{}'::uuid[],
  _failed_web_ids uuid[] DEFAULT '{}'::uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  _row public.dm_push_dispatches%ROWTYPE;
  _now timestamptz := pg_catalog.clock_timestamp();
  _safe_cooldown integer := LEAST(GREATEST(COALESCE(_cooldown_seconds, 60), 0), 300);
  _accepted integer := GREATEST(COALESCE(_accepted_count, 0), 0);
  _transient integer := GREATEST(COALESCE(_transient_failed_count, 0), 0);
  _permanent integer := GREATEST(COALESCE(_permanent_failed_count, 0), 0);
  _clean_err text := NULLIF(pg_catalog.left(COALESCE(_last_error, ''), 120), '');
  _has_newer_pending boolean := false;
  _same_tracked boolean := false;
  _next_accepted_native uuid[];
  _next_accepted_web uuid[];
  _next_failed_native uuid[];
  _next_failed_web uuid[];
  _total_accepted integer;
  _total_remaining_failed integer;
  _next_status text;
  _next_attempt timestamptz := NULL;
  _next_retry integer;
  _backoff_secs integer;
BEGIN
  IF _recipient_id IS NULL OR _thread_id IS NULL OR _claim_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'invalid_arguments');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('dm_push:' || _recipient_id::text || ':' || _thread_id::text, 0)
  );

  SELECT *
  INTO _row
  FROM public.dm_push_dispatches d
  WHERE d.recipient_id = _recipient_id
    AND d.thread_id = _thread_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;

  IF _row.active_claim_id IS DISTINCT FROM _claim_id THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'stale_claim');
  END IF;

  _same_tracked := (
    _row.tracked_message_id IS NOT NULL
    AND _row.active_message_id IS NOT NULL
    AND _row.tracked_message_id = _row.active_message_id
  );

  -- Merge endpoint-level outcomes strictly for the same tracked message
  SELECT COALESCE(array_agg(DISTINCT x), '{}'::uuid[])
  INTO _next_accepted_native
  FROM unnest(
    CASE WHEN _same_tracked THEN COALESCE(_row.accepted_native_device_ids, '{}'::uuid[]) ELSE '{}'::uuid[] END
    || COALESCE(_accepted_native_ids, '{}'::uuid[])
  ) AS x
  WHERE x IS NOT NULL;

  SELECT COALESCE(array_agg(DISTINCT x), '{}'::uuid[])
  INTO _next_accepted_web
  FROM unnest(
    CASE WHEN _same_tracked THEN COALESCE(_row.accepted_web_sub_ids, '{}'::uuid[]) ELSE '{}'::uuid[] END
    || COALESCE(_accepted_web_ids, '{}'::uuid[])
  ) AS x
  WHERE x IS NOT NULL;

  -- Failed targets = only currently transiently failed endpoints (never re-including accepted IDs)
  SELECT COALESCE(array_agg(DISTINCT x), '{}'::uuid[])
  INTO _next_failed_native
  FROM unnest(COALESCE(_failed_native_ids, '{}'::uuid[])) AS x
  WHERE x IS NOT NULL AND NOT (x = ANY(_next_accepted_native));

  SELECT COALESCE(array_agg(DISTINCT x), '{}'::uuid[])
  INTO _next_failed_web
  FROM unnest(COALESCE(_failed_web_ids, '{}'::uuid[])) AS x
  WHERE x IS NOT NULL AND NOT (x = ANY(_next_accepted_web));

  _total_accepted := GREATEST(
    _accepted,
    COALESCE(array_length(_next_accepted_native, 1), 0) + COALESCE(array_length(_next_accepted_web, 1), 0)
  );
  _total_remaining_failed :=
    COALESCE(array_length(_next_failed_native, 1), 0) + COALESCE(array_length(_next_failed_web, 1), 0);

  _has_newer_pending := (
    _row.pending_message_id IS NOT NULL
    AND _row.active_message_id IS NOT NULL
    AND _row.pending_message_id <> _row.active_message_id
  );

  IF _total_accepted > 0 THEN
    IF _transient > 0 AND _row.retry_count < 3 THEN
      -- Preserve current message endpoint outcomes for targeted retry, OR if a newer deferred message
      -- superseded pending_message_id during cooldown, schedule deferred delivery for the newer message.
      _next_retry := _row.retry_count + 1;
      _backoff_secs := CASE _next_retry WHEN 1 THEN 60 WHEN 2 THEN 180 ELSE 420 END;
      _next_status := CASE WHEN _has_newer_pending THEN 'deferred' ELSE 'partial_failure' END;
      _next_attempt := _now + pg_catalog.make_interval(secs => _backoff_secs);

      UPDATE public.dm_push_dispatches
      SET last_message_id = COALESCE(_row.active_message_id, _row.last_message_id),
          last_pushed_at = _now,
          cooldown_until = _now + pg_catalog.make_interval(secs => _safe_cooldown),
          dispatch_count = dispatch_count + 1,
          delivery_status = _next_status,
          active_claim_id = NULL,
          active_message_id = NULL,
          claim_expires_at = NULL,
          next_attempt_at = _next_attempt,
          retry_count = CASE WHEN _has_newer_pending THEN 0 ELSE _next_retry END,
          provider_accepted_count = _total_accepted,
          provider_failed_count = _transient + _permanent,
          tracked_message_id = _row.active_message_id,
          accepted_native_device_ids = _next_accepted_native,
          accepted_web_sub_ids = _next_accepted_web,
          failed_native_device_ids = _next_failed_native,
          failed_web_sub_ids = _next_failed_web,
          last_error = _clean_err,
          last_attempt_at = _now,
          updated_at = _now
      WHERE recipient_id = _recipient_id
        AND thread_id = _thread_id;
    ELSIF _has_newer_pending THEN
      _next_status := 'deferred';
      _next_attempt := GREATEST(
        _now + pg_catalog.make_interval(secs => _safe_cooldown),
        COALESCE(_row.next_attempt_at, _now)
      );

      UPDATE public.dm_push_dispatches
      SET last_message_id = COALESCE(_row.active_message_id, _row.last_message_id),
          last_pushed_at = _now,
          cooldown_until = _now + pg_catalog.make_interval(secs => _safe_cooldown),
          dispatch_count = dispatch_count + 1,
          delivery_status = _next_status,
          active_claim_id = NULL,
          active_message_id = NULL,
          claim_expires_at = NULL,
          next_attempt_at = _next_attempt,
          retry_count = 0,
          provider_accepted_count = _total_accepted,
          provider_failed_count = _transient + _permanent,
          tracked_message_id = _row.active_message_id,
          accepted_native_device_ids = _next_accepted_native,
          accepted_web_sub_ids = _next_accepted_web,
          failed_native_device_ids = _next_failed_native,
          failed_web_sub_ids = _next_failed_web,
          last_error = _clean_err,
          last_attempt_at = _now,
          updated_at = _now
      WHERE recipient_id = _recipient_id
        AND thread_id = _thread_id;
    ELSE
      _next_status := CASE
        WHEN _transient > 0 AND (_total_remaining_failed > 0 OR _row.retry_count >= 3) THEN 'partial_failure'
        ELSE 'provider_accepted'
      END;

      UPDATE public.dm_push_dispatches
      SET last_message_id = COALESCE(_row.active_message_id, _row.last_message_id),
          last_pushed_at = _now,
          cooldown_until = _now + pg_catalog.make_interval(secs => _safe_cooldown),
          dispatch_count = dispatch_count + 1,
          delivery_status = _next_status,
          active_claim_id = NULL,
          active_message_id = NULL,
          claim_expires_at = NULL,
          pending_message_id = NULL,
          pending_sender_id = NULL,
          pending_created_at = NULL,
          next_attempt_at = NULL,
          retry_count = 0,
          provider_accepted_count = _total_accepted,
          provider_failed_count = _transient + _permanent,
          tracked_message_id = _row.active_message_id,
          accepted_native_device_ids = _next_accepted_native,
          accepted_web_sub_ids = _next_accepted_web,
          failed_native_device_ids = NULL,
          failed_web_sub_ids = NULL,
          last_error = _clean_err,
          last_attempt_at = _now,
          updated_at = _now
      WHERE recipient_id = _recipient_id
        AND thread_id = _thread_id;
    END IF;
  ELSIF _transient > 0 AND _row.retry_count < 3 THEN
    _next_retry := _row.retry_count + 1;
    _backoff_secs := CASE _next_retry WHEN 1 THEN 60 WHEN 2 THEN 180 ELSE 420 END;
    _next_status := 'retry_pending';
    _next_attempt := _now + pg_catalog.make_interval(secs => _backoff_secs);

    UPDATE public.dm_push_dispatches
    SET cooldown_until = _now,
        delivery_status = _next_status,
        active_claim_id = NULL,
        active_message_id = NULL,
        claim_expires_at = NULL,
        pending_message_id = COALESCE(_row.pending_message_id, _row.active_message_id),
        next_attempt_at = _next_attempt,
        retry_count = _next_retry,
        provider_accepted_count = 0,
        provider_failed_count = _transient + _permanent,
        tracked_message_id = _row.active_message_id,
        accepted_native_device_ids = _next_accepted_native,
        accepted_web_sub_ids = _next_accepted_web,
        failed_native_device_ids = _next_failed_native,
        failed_web_sub_ids = _next_failed_web,
        last_error = COALESCE(_clean_err, 'transient_provider_failure'),
        last_attempt_at = _now,
        updated_at = _now
    WHERE recipient_id = _recipient_id
      AND thread_id = _thread_id;
  ELSE
    _next_status := CASE
      WHEN _transient > 0 OR _permanent > 0 THEN 'failed_permanent'
      ELSE 'cancelled'
    END;

    UPDATE public.dm_push_dispatches
    SET cooldown_until = _now,
        delivery_status = _next_status,
        active_claim_id = NULL,
        active_message_id = NULL,
        claim_expires_at = NULL,
        pending_message_id = CASE WHEN _has_newer_pending THEN _row.pending_message_id ELSE NULL END,
        pending_sender_id = CASE WHEN _has_newer_pending THEN _row.pending_sender_id ELSE NULL END,
        pending_created_at = CASE WHEN _has_newer_pending THEN _row.pending_created_at ELSE NULL END,
        next_attempt_at = CASE WHEN _has_newer_pending THEN _now + interval '60 seconds' ELSE NULL END,
        provider_accepted_count = 0,
        provider_failed_count = _transient + _permanent,
        tracked_message_id = _row.active_message_id,
        accepted_native_device_ids = _next_accepted_native,
        accepted_web_sub_ids = _next_accepted_web,
        failed_native_device_ids = NULL,
        failed_web_sub_ids = NULL,
        last_error = _clean_err,
        last_attempt_at = _now,
        updated_at = _now
    WHERE recipient_id = _recipient_id
      AND thread_id = _thread_id;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'delivery_status', _next_status,
    'next_attempt_at', _next_attempt,
    'accepted_native_device_ids', _next_accepted_native,
    'accepted_web_sub_ids', _next_accepted_web,
    'failed_native_device_ids', _next_failed_native,
    'failed_web_sub_ids', _next_failed_web
  );
END;
$function$;

-- 5. Atomic cron pickup for due deferred catch-up alerts, retries & abandoned claims
-- Distinguishes fresh deferred messages (targets all active endpoints) from retries of the same message
-- (targets only failed or unresolved endpoints, never resending to already-accepted endpoints).
CREATE OR REPLACE FUNCTION public.dm_claim_due_push_dispatches(
  _limit integer DEFAULT 20,
  _ttl_seconds integer DEFAULT 86400
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  _cfg public.dm_rate_limit_config%ROWTYPE;
  _now timestamptz := pg_catalog.clock_timestamp();
  _safe_limit integer := LEAST(GREATEST(COALESCE(_limit, 20), 1), 50);
  _safe_ttl integer := LEAST(GREATEST(COALESCE(_ttl_seconds, 86400), 60), 604800);
  _candidate public.dm_push_dispatches%ROWTYPE;
  _thread public.dm_threads%ROWTYPE;
  _msg public.dm_messages%ROWTYPE;
  _recipient_read_at timestamptz;
  _recipient_notify boolean;
  _target_msg_id uuid;
  _claim_id uuid;
  _claimed jsonb := '[]'::pg_catalog.jsonb;
  _cancelled integer := 0;
  _expired integer := 0;
  _recovered integer := 0;
  _is_abandoned boolean;
  _is_same_msg_retry boolean;
  _eff_exclude_native uuid[];
  _eff_exclude_web uuid[];
  _eff_target_native uuid[];
  _eff_target_web uuid[];
BEGIN
  SELECT * INTO _cfg FROM public.dm_rate_limit_config WHERE id = true;
  IF NOT FOUND OR (
    NOT COALESCE(_cfg.messaging_enabled, false)
    AND NOT COALESCE(_cfg.pilot_enabled, false)
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'claims', _claimed,
      'cancelled', 0,
      'expired', 0,
      'abandonedRecovered', 0
    );
  END IF;

  FOR _candidate IN
    SELECT d.*
    FROM public.dm_push_dispatches d
    WHERE (
      d.pending_message_id IS NOT NULL
      AND d.next_attempt_at IS NOT NULL
      AND d.next_attempt_at <= _now
      AND d.delivery_status IN ('deferred', 'retry_pending', 'partial_failure')
    )
    OR (
      d.delivery_status = 'claimed'
      AND d.claim_expires_at IS NOT NULL
      AND d.claim_expires_at <= _now
    )
    ORDER BY COALESCE(d.next_attempt_at, d.claim_expires_at) ASC
    LIMIT _safe_limit
    FOR UPDATE OF d SKIP LOCKED
  LOOP
    _is_abandoned := (_candidate.delivery_status = 'claimed');
    _target_msg_id := COALESCE(_candidate.pending_message_id, _candidate.active_message_id);

    IF _target_msg_id IS NULL THEN
      UPDATE public.dm_push_dispatches
      SET delivery_status = 'cancelled',
          active_claim_id = NULL,
          active_message_id = NULL,
          claim_expires_at = NULL,
          pending_message_id = NULL,
          pending_sender_id = NULL,
          pending_created_at = NULL,
          next_attempt_at = NULL,
          failed_native_device_ids = NULL,
          failed_web_sub_ids = NULL,
          updated_at = _now
      WHERE recipient_id = _candidate.recipient_id
        AND thread_id = _candidate.thread_id;
      _cancelled := _cancelled + 1;
      CONTINUE;
    END IF;

    SELECT * INTO _thread FROM public.dm_threads t WHERE t.id = _candidate.thread_id;
    SELECT * INTO _msg FROM public.dm_messages m WHERE m.id = _target_msg_id AND m.thread_id = _candidate.thread_id;

    IF NOT FOUND OR _msg.id IS NULL OR _thread.id IS NULL THEN
      UPDATE public.dm_push_dispatches
      SET delivery_status = 'cancelled',
          active_claim_id = NULL,
          active_message_id = NULL,
          claim_expires_at = NULL,
          pending_message_id = NULL,
          pending_sender_id = NULL,
          pending_created_at = NULL,
          next_attempt_at = NULL,
          failed_native_device_ids = NULL,
          failed_web_sub_ids = NULL,
          updated_at = _now
      WHERE recipient_id = _candidate.recipient_id
        AND thread_id = _candidate.thread_id;
      _cancelled := _cancelled + 1;
      CONTINUE;
    END IF;

    IF _msg.created_at < _now - pg_catalog.make_interval(secs => _safe_ttl) THEN
      UPDATE public.dm_push_dispatches
      SET delivery_status = 'expired',
          active_claim_id = NULL,
          active_message_id = NULL,
          claim_expires_at = NULL,
          pending_message_id = NULL,
          pending_sender_id = NULL,
          pending_created_at = NULL,
          next_attempt_at = NULL,
          failed_native_device_ids = NULL,
          failed_web_sub_ids = NULL,
          last_error = 'ttl_expired',
          updated_at = _now
      WHERE recipient_id = _candidate.recipient_id
        AND thread_id = _candidate.thread_id;
      _expired := _expired + 1;
      CONTINUE;
    END IF;

    _recipient_read_at := CASE
      WHEN _candidate.recipient_id = _thread.participant_low_id THEN _thread.low_last_read_at
      WHEN _candidate.recipient_id = _thread.participant_high_id THEN _thread.high_last_read_at
      ELSE NULL
    END;

    SELECT COALESCE(p.message_notifications_enabled, true)
    INTO _recipient_notify
    FROM public.dm_privacy_settings p
    WHERE p.user_id = _candidate.recipient_id;

    IF (_candidate.recipient_id <> _thread.participant_low_id AND _candidate.recipient_id <> _thread.participant_high_id)
       OR _msg.sender_id IS NULL
       OR _msg.sender_id = _candidate.recipient_id
       OR _thread.status NOT IN ('accepted', 'pending')
       OR NOT public._dm_actor_pair_allowed(_msg.sender_id, _candidate.recipient_id)
       OR public._dm_pair_is_blocked(_msg.sender_id, _candidate.recipient_id)
       OR NOT COALESCE(_recipient_notify, true)
       OR (_recipient_read_at IS NOT NULL AND _recipient_read_at >= _msg.created_at) THEN
      UPDATE public.dm_push_dispatches
      SET delivery_status = 'cancelled',
          active_claim_id = NULL,
          active_message_id = NULL,
          claim_expires_at = NULL,
          pending_message_id = NULL,
          pending_sender_id = NULL,
          pending_created_at = NULL,
          next_attempt_at = NULL,
          failed_native_device_ids = NULL,
          failed_web_sub_ids = NULL,
          last_error = CASE
            WHEN _recipient_read_at IS NOT NULL AND _recipient_read_at >= _msg.created_at THEN 'read_before_retry'
            WHEN _thread.status = 'blocked' OR public._dm_pair_is_blocked(_msg.sender_id, _candidate.recipient_id) THEN 'blocked'
            WHEN NOT COALESCE(_recipient_notify, true) THEN 'notifications_disabled'
            ELSE 'ineligible'
          END,
          updated_at = _now
      WHERE recipient_id = _candidate.recipient_id
        AND thread_id = _candidate.thread_id;
      _cancelled := _cancelled + 1;
      CONTINUE;
    END IF;

    IF _is_abandoned AND _candidate.retry_count >= 3 THEN
      UPDATE public.dm_push_dispatches
      SET delivery_status = 'failed_permanent',
          active_claim_id = NULL,
          active_message_id = NULL,
          claim_expires_at = NULL,
          pending_message_id = NULL,
          pending_sender_id = NULL,
          pending_created_at = NULL,
          next_attempt_at = NULL,
          failed_native_device_ids = NULL,
          failed_web_sub_ids = NULL,
          last_error = 'abandoned_max_retries',
          updated_at = _now
      WHERE recipient_id = _candidate.recipient_id
        AND thread_id = _candidate.thread_id;
      _cancelled := _cancelled + 1;
      CONTINUE;
    END IF;

    _is_same_msg_retry := (
      _candidate.tracked_message_id IS NOT NULL
      AND _candidate.tracked_message_id = _target_msg_id
    );

    IF _is_same_msg_retry THEN
      -- Preserve accepted endpoint exclusions and any recorded failed endpoint target lists
      _eff_exclude_native := COALESCE(_candidate.accepted_native_device_ids, '{}'::uuid[]);
      _eff_exclude_web := COALESCE(_candidate.accepted_web_sub_ids, '{}'::uuid[]);
      _eff_target_native := _candidate.failed_native_device_ids;
      _eff_target_web := _candidate.failed_web_sub_ids;
    ELSE
      -- Fresh deferred message targets all currently eligible active endpoints
      _eff_exclude_native := '{}'::uuid[];
      _eff_exclude_web := '{}'::uuid[];
      _eff_target_native := NULL;
      _eff_target_web := NULL;
    END IF;

    _claim_id := gen_random_uuid();
    IF _is_abandoned THEN
      _recovered := _recovered + 1;
    END IF;

    UPDATE public.dm_push_dispatches
    SET delivery_status = 'claimed',
        active_claim_id = _claim_id,
        active_message_id = _target_msg_id,
        claim_expires_at = _now + interval '90 seconds',
        pending_message_id = _target_msg_id,
        pending_sender_id = _msg.sender_id,
        pending_created_at = _msg.created_at,
        next_attempt_at = NULL,
        retry_count = CASE
          WHEN _is_abandoned THEN _candidate.retry_count + 1
          WHEN _is_same_msg_retry THEN _candidate.retry_count
          ELSE 0
        END,
        tracked_message_id = _target_msg_id,
        accepted_native_device_ids = _eff_exclude_native,
        accepted_web_sub_ids = _eff_exclude_web,
        failed_native_device_ids = _eff_target_native,
        failed_web_sub_ids = _eff_target_web,
        last_attempt_at = _now,
        updated_at = _now
    WHERE recipient_id = _candidate.recipient_id
      AND thread_id = _candidate.thread_id;

    _claimed := _claimed || pg_catalog.jsonb_build_object(
      'claim_id', _claim_id,
      'recipient_id', _candidate.recipient_id,
      'thread_id', _candidate.thread_id,
      'message_id', _target_msg_id,
      'sender_id', _msg.sender_id,
      'is_retry', _is_same_msg_retry,
      'retry_count', CASE
        WHEN _is_abandoned THEN _candidate.retry_count + 1
        WHEN _is_same_msg_retry THEN _candidate.retry_count
        ELSE 0
      END,
      'recovered_from_abandoned', _is_abandoned,
      'target_native_device_ids', CASE WHEN _eff_target_native IS NULL THEN NULL ELSE pg_catalog.to_jsonb(_eff_target_native) END,
      'target_web_sub_ids', CASE WHEN _eff_target_web IS NULL THEN NULL ELSE pg_catalog.to_jsonb(_eff_target_web) END,
      'exclude_native_device_ids', pg_catalog.to_jsonb(_eff_exclude_native),
      'exclude_web_sub_ids', pg_catalog.to_jsonb(_eff_exclude_web)
    );
  END LOOP;

  RETURN pg_catalog.jsonb_build_object(
    'claims', _claimed,
    'cancelled', _cancelled,
    'expired', _expired,
    'abandonedRecovered', _recovered
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.dm_claim_push_notification(uuid, uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dm_claim_push_notification(uuid, uuid, uuid, integer) TO service_role;

REVOKE ALL ON FUNCTION public.dm_finalize_push_dispatch(uuid, uuid, uuid, integer, integer, integer, text, integer, uuid[], uuid[], uuid[], uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dm_finalize_push_dispatch(uuid, uuid, uuid, integer, integer, integer, text, integer, uuid[], uuid[], uuid[], uuid[]) TO service_role;

REVOKE ALL ON FUNCTION public.dm_claim_due_push_dispatches(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dm_claim_due_push_dispatches(integer, integer) TO service_role;
