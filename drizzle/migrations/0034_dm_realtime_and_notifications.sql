-- CE-07: Realtime Messaging and Push Notification Coordination
-- Candidate migration only — DO NOT apply without owner deployment approval.
-- Public messaging remains disabled by default via dm_rate_limit_config.messaging_enabled = false.

-- 1. Dedicated recipient notification preference for private messages (default opt-in once DM is enabled)
ALTER TABLE public.dm_privacy_settings
  ADD COLUMN IF NOT EXISTS message_notifications_enabled boolean NOT NULL DEFAULT true;

-- 2. Thread-scoped push notification deduplication & cooldown state
-- Keeps at most 1 row per (recipient_id, thread_id) instead of inserting permanent per-message notification rows.
CREATE TABLE IF NOT EXISTS public.dm_push_dispatches (
  recipient_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  thread_id uuid NOT NULL REFERENCES public.dm_threads(id) ON DELETE CASCADE,
  last_message_id uuid NOT NULL,
  last_pushed_at timestamptz NOT NULL DEFAULT now(),
  cooldown_until timestamptz NOT NULL DEFAULT now(),
  dispatch_count bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (recipient_id, thread_id)
);

CREATE INDEX IF NOT EXISTS idx_dm_push_dispatches_thread
  ON public.dm_push_dispatches (thread_id);

ALTER TABLE public.dm_push_dispatches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.dm_push_dispatches FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.dm_push_dispatches TO service_role;

DROP POLICY IF EXISTS "dm_push_dispatches server only" ON public.dm_push_dispatches;
CREATE POLICY "dm_push_dispatches server only"
  ON public.dm_push_dispatches
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

-- 3. Atomic cross-worker push notification claim RPC
-- Prevents duplicate push delivery on retries/concurrent Workers, enforces cooldown grouping for rapid unread bursts,
-- resets cooldown automatically once the recipient has marked the thread read, and validates preferences/blocks/gate.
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
  _recipient_id uuid;
  _recipient_notify boolean;
  _recipient_read_at timestamptz;
  _existing public.dm_push_dispatches%ROWTYPE;
  _now timestamptz := pg_catalog.clock_timestamp();
  _safe_cooldown integer := LEAST(GREATEST(COALESCE(_cooldown_seconds, 60), 0), 300);
BEGIN
  IF _thread_id IS NULL OR _message_id IS NULL OR _sender_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'invalid_arguments');
  END IF;

  SELECT * INTO _cfg FROM public.dm_rate_limit_config WHERE id = true;
  IF NOT FOUND OR NOT COALESCE(_cfg.messaging_enabled, false) THEN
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

  IF _recipient_id = _sender_id THEN
    RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'self_recipient');
  END IF;

  IF _thread.status NOT IN ('accepted', 'pending') THEN
    RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'thread_not_notifiable');
  END IF;

  IF public._dm_pair_is_blocked(_sender_id, _recipient_id) THEN
    RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'blocked');
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.dm_messages m
    WHERE m.id = _message_id
      AND m.thread_id = _thread_id
      AND m.sender_id = _sender_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'message_not_found');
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
    IF _existing.last_message_id = _message_id THEN
      RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'duplicate_message');
    END IF;

    -- Allow immediate notification if recipient already read the thread after the previous push;
    -- otherwise enforce the per-thread cooldown window during rapid-fire bursts.
    IF _now < _existing.cooldown_until
       AND NOT (_recipient_read_at IS NOT NULL AND _recipient_read_at >= _existing.last_pushed_at) THEN
      RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'cooldown_active');
    END IF;

    UPDATE public.dm_push_dispatches
    SET
      last_message_id = _message_id,
      last_pushed_at = _now,
      cooldown_until = _now + pg_catalog.make_interval(secs => _safe_cooldown),
      dispatch_count = public.dm_push_dispatches.dispatch_count + 1
    WHERE recipient_id = _recipient_id
      AND thread_id = _thread_id;
  ELSE
    INSERT INTO public.dm_push_dispatches (
      recipient_id,
      thread_id,
      last_message_id,
      last_pushed_at,
      cooldown_until,
      dispatch_count
    )
    VALUES (
      _recipient_id,
      _thread_id,
      _message_id,
      _now,
      _now + pg_catalog.make_interval(secs => _safe_cooldown),
      1
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'should_notify', true,
    'recipient_id', _recipient_id,
    'thread_id', _thread_id,
    'message_id', _message_id,
    'thread_status', _thread.status
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.dm_claim_push_notification(uuid, uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dm_claim_push_notification(uuid, uuid, uuid, integer) TO service_role;

-- 4. Harden dm_messages SELECT RLS for Realtime: enforce feature gate, active session (auth.sessions),
--    participant membership, and block status without granting authenticated direct execute on internal helpers.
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
  _cfg public.dm_rate_limit_config%ROWTYPE;
BEGIN
  IF _thread_id IS NULL OR _actor_id IS NULL OR auth.uid() IS NULL OR _actor_id <> auth.uid() THEN
    RETURN false;
  END IF;

  SELECT * INTO _cfg FROM public.dm_rate_limit_config WHERE id = true;
  IF NOT FOUND OR NOT COALESCE(_cfg.messaging_enabled, false) THEN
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
    WHERE s.id = _session_id
      AND s.user_id = _actor_id
      AND (s.not_after IS NULL OR s.not_after > pg_catalog.now())
  ) THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.dm_threads t
    WHERE t.id = _thread_id
      AND (_actor_id = t.participant_low_id OR _actor_id = t.participant_high_id)
      AND t.status <> 'blocked'
      AND NOT public._dm_pair_is_blocked(t.participant_low_id, t.participant_high_id)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public._dm_realtime_can_select_thread(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._dm_realtime_can_select_thread(uuid, uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS "dm_messages participant select only" ON public.dm_messages;
CREATE POLICY "dm_messages participant select only"
  ON public.dm_messages
  FOR SELECT
  TO authenticated
  USING (
    public._dm_realtime_can_select_thread(dm_messages.thread_id, auth.uid())
  );

-- 5. Publish ONLY public.dm_messages to Supabase Realtime (active session + participant + block + feature-gate RLS enforced on SELECT).
-- Keeping dm_threads, dm_reports, dm_blocks, dm_privacy_settings, and dm_push_dispatches unpublished
-- minimizes WAL broadcast volume and preserves low_last_read_at/high_last_read_at column privacy.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1
       FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime'
         AND schemaname = 'public'
         AND tablename = 'dm_messages'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.dm_messages;
  END IF;
END
$$;
