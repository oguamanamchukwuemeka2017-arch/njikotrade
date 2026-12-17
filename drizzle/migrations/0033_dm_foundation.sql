-- Migration 0033 (CE-05 Foundation)
-- Secure Private Messaging Database & Privacy Foundation (free, text-only, max 1,000 chars).
-- Public messaging remains DISABLED by default via dm_rate_limit_config.messaging_enabled = false
-- until CE-06, CE-07, and CE-08 safety requirements are completed.
-- Uses non-cascading foreign keys to auth.users / dm_threads so no destructive account-deletion
-- cascade occurs before the dedicated account-deletion & retention policy is approved.
-- Preserves Master Prompt v39.0, INT-1, INT-3, payments, subscriptions, balances,
-- existing notification security, Web Push, iPhone PWA, and Android FCM.

-- 1. Configurable feature gate, conservative rate limits & anti-spam settings
CREATE TABLE IF NOT EXISTS public.dm_rate_limit_config (
  id boolean PRIMARY KEY DEFAULT true CHECK (id = true),
  messaging_enabled boolean NOT NULL DEFAULT false,
  max_new_threads_per_hour integer NOT NULL DEFAULT 5 CHECK (max_new_threads_per_hour BETWEEN 1 AND 100),
  max_new_threads_per_day integer NOT NULL DEFAULT 15 CHECK (max_new_threads_per_day BETWEEN 1 AND 500),
  max_messages_per_minute integer NOT NULL DEFAULT 12 CHECK (max_messages_per_minute BETWEEN 1 AND 120),
  max_messages_per_day integer NOT NULL DEFAULT 120 CHECK (max_messages_per_day BETWEEN 1 AND 2000),
  pending_request_max_messages integer NOT NULL DEFAULT 1 CHECK (pending_request_max_messages BETWEEN 1 AND 5),
  rejection_cooldown_days integer NOT NULL DEFAULT 30 CHECK (rejection_cooldown_days BETWEEN 1 AND 365),
  max_reports_per_day integer NOT NULL DEFAULT 10 CHECK (max_reports_per_day BETWEEN 1 AND 100),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.dm_rate_limit_config (id)
VALUES (true)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.dm_rate_limit_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.dm_rate_limit_config FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.dm_rate_limit_config TO service_role;

DROP POLICY IF EXISTS "dm_rate_limit_config server only" ON public.dm_rate_limit_config;
CREATE POLICY "dm_rate_limit_config server only"
  ON public.dm_rate_limit_config
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

-- Feature-gate helper for authenticated SELECT RLS policies (returns false until messaging is enabled)
CREATE OR REPLACE FUNCTION public._dm_is_enabled_for_rls()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT COALESCE(
    (SELECT c.messaging_enabled FROM public.dm_rate_limit_config c WHERE c.id = true),
    false
  );
$function$;

REVOKE ALL ON FUNCTION public._dm_is_enabled_for_rls() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._dm_is_enabled_for_rls() TO authenticated, service_role;

-- 2. Recipient messaging privacy preferences (conservative default: 'followers')
--    Non-cascading FK to auth.users pending separate approved account-deletion lifecycle.
CREATE TABLE IF NOT EXISTS public.dm_privacy_settings (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id),
  allow_messages_from text NOT NULL DEFAULT 'followers'
    CHECK (allow_messages_from IN ('everyone', 'followers', 'following', 'nobody')),
  read_receipts_enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.dm_privacy_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.dm_privacy_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.dm_privacy_settings TO authenticated;
GRANT ALL ON TABLE public.dm_privacy_settings TO service_role;

DROP POLICY IF EXISTS "dm_privacy_settings select own" ON public.dm_privacy_settings;
CREATE POLICY "dm_privacy_settings select own"
  ON public.dm_privacy_settings
  FOR SELECT
  TO authenticated
  USING (public._dm_is_enabled_for_rls() AND auth.uid() = user_id);

DROP POLICY IF EXISTS "dm_privacy_settings insert own" ON public.dm_privacy_settings;
DROP POLICY IF EXISTS "dm_privacy_settings update own" ON public.dm_privacy_settings;

-- 3. User-to-user messaging blocks
CREATE TABLE IF NOT EXISTS public.dm_blocks (
  blocker_id uuid NOT NULL REFERENCES auth.users(id),
  blocked_id uuid NOT NULL REFERENCES auth.users(id),
  reason text CHECK (reason IS NULL OR char_length(reason) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);

CREATE INDEX IF NOT EXISTS idx_dm_blocks_blocked
  ON public.dm_blocks (blocked_id, blocker_id);

ALTER TABLE public.dm_blocks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.dm_blocks FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.dm_blocks TO authenticated;
GRANT ALL ON TABLE public.dm_blocks TO service_role;

DROP POLICY IF EXISTS "dm_blocks read own only" ON public.dm_blocks;
CREATE POLICY "dm_blocks read own only"
  ON public.dm_blocks
  FOR SELECT
  TO authenticated
  USING (public._dm_is_enabled_for_rls() AND auth.uid() = blocker_id);

-- 4. One-to-one threads with canonical participant ordering & unique pair lock
CREATE TABLE IF NOT EXISTS public.dm_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  participant_low_id uuid NOT NULL REFERENCES auth.users(id),
  participant_high_id uuid NOT NULL REFERENCES auth.users(id),
  initiator_id uuid NOT NULL REFERENCES auth.users(id),
  recipient_id uuid NOT NULL REFERENCES auth.users(id),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'rejected', 'blocked')),
  accepted_at timestamptz,
  rejected_at timestamptz,
  rejection_count integer NOT NULL DEFAULT 0 CHECK (rejection_count >= 0),
  rejection_cooldown_until timestamptz,
  initial_trade_id uuid REFERENCES public.trades(id) ON DELETE SET NULL,
  last_message_id uuid,
  last_message_at timestamptz,
  last_message_sender_id uuid REFERENCES auth.users(id),
  low_last_read_at timestamptz,
  high_last_read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_dm_threads_canonical_order CHECK (participant_low_id < participant_high_id),
  CONSTRAINT chk_dm_threads_roles CHECK (
    initiator_id IN (participant_low_id, participant_high_id)
    AND recipient_id IN (participant_low_id, participant_high_id)
    AND initiator_id <> recipient_id
  ),
  CONSTRAINT uq_dm_threads_canonical_pair UNIQUE (participant_low_id, participant_high_id)
);

CREATE INDEX IF NOT EXISTS idx_dm_threads_low_cursor
  ON public.dm_threads (participant_low_id, status, updated_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_dm_threads_high_cursor
  ON public.dm_threads (participant_high_id, status, updated_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_dm_threads_initiator_created
  ON public.dm_threads (initiator_id, created_at DESC);

ALTER TABLE public.dm_threads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.dm_threads FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  participant_low_id,
  participant_high_id,
  initiator_id,
  recipient_id,
  status,
  accepted_at,
  rejected_at,
  rejection_count,
  rejection_cooldown_until,
  initial_trade_id,
  last_message_id,
  last_message_at,
  last_message_sender_id,
  created_at,
  updated_at
) ON TABLE public.dm_threads TO authenticated;
GRANT ALL ON TABLE public.dm_threads TO service_role;

DROP POLICY IF EXISTS "dm_threads participant select only" ON public.dm_threads;
CREATE POLICY "dm_threads participant select only"
  ON public.dm_threads
  FOR SELECT
  TO authenticated
  USING (
    public._dm_is_enabled_for_rls()
    AND (auth.uid() = participant_low_id OR auth.uid() = participant_high_id)
  );

-- 5. Text-only messages (<= 1,000 chars, idempotency key support, non-cascading)
CREATE TABLE IF NOT EXISTS public.dm_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id uuid NOT NULL REFERENCES public.dm_threads(id),
  sender_id uuid NOT NULL REFERENCES auth.users(id),
  body text NOT NULL CHECK (char_length(btrim(body)) >= 1 AND char_length(body) <= 1000),
  referenced_trade_id uuid REFERENCES public.trades(id) ON DELETE SET NULL,
  client_msg_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_dm_messages_thread_sender_client
  ON public.dm_messages (thread_id, sender_id, client_msg_id)
  WHERE client_msg_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_dm_messages_thread_cursor
  ON public.dm_messages (thread_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_dm_messages_sender_created
  ON public.dm_messages (sender_id, created_at DESC);

ALTER TABLE public.dm_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.dm_messages FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.dm_messages TO authenticated;
GRANT ALL ON TABLE public.dm_messages TO service_role;

DROP POLICY IF EXISTS "dm_messages participant select only" ON public.dm_messages;
CREATE POLICY "dm_messages participant select only"
  ON public.dm_messages
  FOR SELECT
  TO authenticated
  USING (
    public._dm_is_enabled_for_rls()
    AND EXISTS (
      SELECT 1
      FROM public.dm_threads t
      WHERE t.id = dm_messages.thread_id
        AND (auth.uid() = t.participant_low_id OR auth.uid() = t.participant_high_id)
    )
  );

-- 6. Abuse reports (reporter-scoped visibility + audited admin evidence review; non-cascading)
CREATE TABLE IF NOT EXISTS public.dm_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid NOT NULL REFERENCES auth.users(id),
  reported_user_id uuid NOT NULL REFERENCES auth.users(id),
  thread_id uuid NOT NULL REFERENCES public.dm_threads(id),
  message_id uuid REFERENCES public.dm_messages(id) ON DELETE SET NULL,
  category text NOT NULL CHECK (category IN ('spam', 'scam_fraud', 'harassment', 'impersonation', 'other')),
  details text CHECK (details IS NULL OR char_length(details) <= 1000),
  message_excerpt text CHECK (message_excerpt IS NULL OR char_length(message_excerpt) <= 1000),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'reviewing', 'resolved_action', 'dismissed')),
  reviewed_by uuid REFERENCES auth.users(id),
  reviewed_at timestamptz,
  resolution_note text CHECK (resolution_note IS NULL OR char_length(resolution_note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (reporter_id <> reported_user_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_dm_reports_reporter_target
  ON public.dm_reports (
    reporter_id,
    thread_id,
    COALESCE(message_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

CREATE INDEX IF NOT EXISTS idx_dm_reports_status_created
  ON public.dm_reports (status, created_at DESC);

ALTER TABLE public.dm_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.dm_reports FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.dm_reports TO authenticated;
GRANT ALL ON TABLE public.dm_reports TO service_role;

DROP POLICY IF EXISTS "dm_reports reporter select own" ON public.dm_reports;
CREATE POLICY "dm_reports reporter select own"
  ON public.dm_reports
  FOR SELECT
  TO authenticated
  USING (public._dm_is_enabled_for_rls() AND auth.uid() = reporter_id);

-- 7. Internal helpers: authoritative session check, feature gate, and bidirectional block check
CREATE OR REPLACE FUNCTION public._dm_require_active_session(_actor_id uuid, _session_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _now timestamptz := pg_catalog.now();
BEGIN
  IF _actor_id IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;
  IF _session_id IS NULL THEN
    RAISE EXCEPTION 'session_revoked';
  END IF;

  PERFORM 1
  FROM auth.sessions s
  WHERE s.id = _session_id
    AND s.user_id = _actor_id
    AND (s.not_after IS NULL OR s.not_after > _now)
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'session_revoked';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public._dm_require_active_session(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._dm_require_active_session(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public._dm_require_enabled()
RETURNS public.dm_rate_limit_config
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _cfg public.dm_rate_limit_config%ROWTYPE;
BEGIN
  SELECT * INTO _cfg FROM public.dm_rate_limit_config WHERE id = true;
  IF _cfg.id IS NULL OR NOT COALESCE(_cfg.messaging_enabled, false) THEN
    RAISE EXCEPTION 'messaging_disabled';
  END IF;
  RETURN _cfg;
END;
$function$;

REVOKE ALL ON FUNCTION public._dm_require_enabled() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._dm_require_enabled() TO service_role;

CREATE OR REPLACE FUNCTION public.dm_verify_access(_actor_id uuid, _session_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _cfg public.dm_rate_limit_config%ROWTYPE;
BEGIN
  PERFORM public._dm_require_active_session(_actor_id, _session_id);
  _cfg := public._dm_require_enabled();
  RETURN pg_catalog.jsonb_build_object('ok', true, 'messaging_enabled', _cfg.messaging_enabled);
END;
$function$;

REVOKE ALL ON FUNCTION public.dm_verify_access(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dm_verify_access(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public._dm_pair_is_blocked(_user_a uuid, _user_b uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.dm_blocks b
    WHERE (b.blocker_id = _user_a AND b.blocked_id = _user_b)
       OR (b.blocker_id = _user_b AND b.blocked_id = _user_a)
  );
$function$;

REVOKE ALL ON FUNCTION public._dm_pair_is_blocked(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._dm_pair_is_blocked(uuid, uuid) TO service_role;

-- 8. Start/request a 1-to-1 conversation or append message atomically under strict lock hierarchy
--    Lock order: dm_pair:<low>:<high> -> dm_sender:<actor_id> -> auth.sessions -> dm_threads -> dm_privacy_settings
CREATE OR REPLACE FUNCTION public.dm_start_or_request_thread(
  _actor_id uuid,
  _session_id uuid,
  _recipient_id uuid,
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
  _low uuid;
  _high uuid;
  _clean_body text := pg_catalog.btrim(COALESCE(_body, ''));
  _cfg public.dm_rate_limit_config%ROWTYPE;
  _thread public.dm_threads%ROWTYPE;
  _existing_msg public.dm_messages%ROWTYPE;
  _msg_id uuid;
  _pref text := 'followers';
  _recipient_follows_actor boolean := false;
  _actor_follows_recipient boolean := false;
  _initial_status text := 'pending';
  _new_hr integer;
  _new_day integer;
  _msg_min integer;
  _msg_day integer;
  _pending_msgs integer;
BEGIN
  _cfg := public._dm_require_enabled();
  PERFORM public._dm_require_active_session(_actor_id, _session_id);

  IF _recipient_id IS NULL OR _recipient_id = _actor_id THEN
    RAISE EXCEPTION 'invalid_recipient';
  END IF;
  IF pg_catalog.char_length(_clean_body) < 1 OR pg_catalog.char_length(_body) > 1000 THEN
    RAISE EXCEPTION 'invalid_message_length';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = _recipient_id) THEN
    RAISE EXCEPTION 'recipient_not_found';
  END IF;

  _low := LEAST(_actor_id, _recipient_id);
  _high := GREATEST(_actor_id, _recipient_id);

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('dm_pair:' || _low::text || ':' || _high::text, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('dm_sender:' || _actor_id::text, 0)
  );

  IF public._dm_pair_is_blocked(_actor_id, _recipient_id) THEN
    RAISE EXCEPTION 'messaging_unavailable';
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

  SELECT *
  INTO _thread
  FROM public.dm_threads t
  WHERE t.participant_low_id = _low
    AND t.participant_high_id = _high
  FOR UPDATE;

  IF _thread.id IS NOT NULL THEN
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

    IF _thread.status = 'blocked' THEN
      RAISE EXCEPTION 'messaging_unavailable';
    ELSIF _thread.status = 'rejected' THEN
      IF _actor_id = _thread.recipient_id THEN
        UPDATE public.dm_threads
        SET status = 'accepted',
            accepted_at = _now,
            rejection_cooldown_until = NULL,
            updated_at = _now
        WHERE id = _thread.id
        RETURNING * INTO _thread;
      ELSE
        RAISE EXCEPTION 'request_rejected_cooldown';
      END IF;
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
  ELSE
    SELECT p.allow_messages_from
    INTO _pref
    FROM public.dm_privacy_settings p
    WHERE p.user_id = _recipient_id
    FOR SHARE;
    _pref := COALESCE(_pref, 'followers');

    SELECT EXISTS (
      SELECT 1 FROM public.follows f
      WHERE f.follower_id = _recipient_id AND f.following_id = _actor_id
    ) INTO _recipient_follows_actor;

    SELECT EXISTS (
      SELECT 1 FROM public.follows f
      WHERE f.follower_id = _actor_id AND f.following_id = _recipient_id
    ) INTO _actor_follows_recipient;

    -- Strict mode semantics:
    -- - nobody: no unsolicited conversations
    -- - following ("People I follow"): only accounts followed by the recipient
    -- - followers ("Followers"): only eligible followers of the recipient
    -- - everyone: any non-blocked account may initiate a message request
    IF _pref = 'nobody' THEN
      RAISE EXCEPTION 'recipient_privacy_restricted';
    ELSIF _pref = 'following' AND NOT _recipient_follows_actor THEN
      RAISE EXCEPTION 'recipient_privacy_restricted';
    ELSIF _pref = 'followers' AND NOT _actor_follows_recipient THEN
      RAISE EXCEPTION 'recipient_privacy_restricted';
    END IF;

    SELECT
      pg_catalog.count(*) FILTER (WHERE t.created_at > _now - interval '1 hour')::integer,
      pg_catalog.count(*) FILTER (WHERE t.created_at > _now - interval '24 hours')::integer
    INTO _new_hr, _new_day
    FROM public.dm_threads t
    WHERE t.initiator_id = _actor_id
      AND t.created_at > _now - interval '24 hours';

    IF _new_hr >= _cfg.max_new_threads_per_hour OR _new_day >= _cfg.max_new_threads_per_day THEN
      RAISE EXCEPTION 'rate_limit_new_threads';
    END IF;

    _initial_status := CASE WHEN _recipient_follows_actor THEN 'accepted' ELSE 'pending' END;

    INSERT INTO public.dm_threads (
      participant_low_id,
      participant_high_id,
      initiator_id,
      recipient_id,
      status,
      accepted_at,
      initial_trade_id,
      created_at,
      updated_at
    )
    VALUES (
      _low,
      _high,
      _actor_id,
      _recipient_id,
      _initial_status,
      CASE WHEN _initial_status = 'accepted' THEN _now ELSE NULL END,
      _trade_id,
      _now,
      _now
    )
    RETURNING * INTO _thread;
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
      low_last_read_at = CASE WHEN _actor_id = _low THEN _now ELSE low_last_read_at END,
      high_last_read_at = CASE WHEN _actor_id = _high THEN _now ELSE high_last_read_at END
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

REVOKE ALL ON FUNCTION public.dm_start_or_request_thread(uuid, uuid, uuid, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dm_start_or_request_thread(uuid, uuid, uuid, text, uuid, uuid) TO service_role;

-- 9. Send a message inside an existing thread (enforces feature gate, session, participant, blocks, rate limits, dedup)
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

REVOKE ALL ON FUNCTION public.dm_send_message(uuid, uuid, uuid, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dm_send_message(uuid, uuid, uuid, text, uuid, uuid) TO service_role;

-- 10. Accept or reject an incoming message request (recipient-only + active session + feature gate)
CREATE OR REPLACE FUNCTION public.dm_respond_to_request(
  _actor_id uuid,
  _session_id uuid,
  _thread_id uuid,
  _decision text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _now timestamptz := pg_catalog.now();
  _thread public.dm_threads%ROWTYPE;
  _cfg public.dm_rate_limit_config%ROWTYPE;
BEGIN
  _cfg := public._dm_require_enabled();
  PERFORM public._dm_require_active_session(_actor_id, _session_id);
  IF _decision NOT IN ('accept', 'reject') THEN RAISE EXCEPTION 'invalid_decision'; END IF;

  SELECT * INTO _thread FROM public.dm_threads t WHERE t.id = _thread_id;
  IF _thread.id IS NULL THEN RAISE EXCEPTION 'thread_not_found'; END IF;
  IF _thread.recipient_id <> _actor_id THEN RAISE EXCEPTION 'forbidden'; END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'dm_pair:' || _thread.participant_low_id::text || ':' || _thread.participant_high_id::text,
      0
    )
  );

  SELECT * INTO _thread FROM public.dm_threads t WHERE t.id = _thread_id FOR UPDATE;
  IF _thread.status <> 'pending' THEN
    RAISE EXCEPTION 'invalid_request_state';
  END IF;

  IF _decision = 'accept' THEN
    UPDATE public.dm_threads
    SET status = 'accepted',
        accepted_at = _now,
        rejection_cooldown_until = NULL,
        updated_at = _now
    WHERE id = _thread.id
    RETURNING * INTO _thread;
  ELSE
    UPDATE public.dm_threads
    SET status = 'rejected',
        rejected_at = _now,
        rejection_count = rejection_count + 1,
        rejection_cooldown_until = _now + pg_catalog.make_interval(days => COALESCE(_cfg.rejection_cooldown_days, 30)),
        updated_at = _now
    WHERE id = _thread.id
    RETURNING * INTO _thread;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'thread_id', _thread.id,
    'status', _thread.status,
    'accepted_at', _thread.accepted_at,
    'rejected_at', _thread.rejected_at
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.dm_respond_to_request(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dm_respond_to_request(uuid, uuid, uuid, text) TO service_role;

-- 11. Participant-only read receipt update (only updates caller's own read cursor)
CREATE OR REPLACE FUNCTION public.dm_mark_thread_read(
  _actor_id uuid,
  _session_id uuid,
  _thread_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _now timestamptz := pg_catalog.now();
  _thread public.dm_threads%ROWTYPE;
BEGIN
  PERFORM public._dm_require_enabled();
  PERFORM public._dm_require_active_session(_actor_id, _session_id);

  SELECT * INTO _thread FROM public.dm_threads t WHERE t.id = _thread_id;
  IF _thread.id IS NULL THEN RAISE EXCEPTION 'thread_not_found'; END IF;
  IF _actor_id NOT IN (_thread.participant_low_id, _thread.participant_high_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  UPDATE public.dm_threads
  SET low_last_read_at = CASE WHEN _actor_id = participant_low_id THEN _now ELSE low_last_read_at END,
      high_last_read_at = CASE WHEN _actor_id = participant_high_id THEN _now ELSE high_last_read_at END
  WHERE id = _thread.id;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'read_at', _now);
END;
$function$;

REVOKE ALL ON FUNCTION public.dm_mark_thread_read(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dm_mark_thread_read(uuid, uuid, uuid) TO service_role;

-- 12. Block & unblock enforcement
CREATE OR REPLACE FUNCTION public.dm_block_user(
  _actor_id uuid,
  _session_id uuid,
  _target_id uuid,
  _reason text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _now timestamptz := pg_catalog.now();
  _low uuid;
  _high uuid;
  _clean_reason text := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(_reason, '')), 300), '');
BEGIN
  PERFORM public._dm_require_enabled();
  PERFORM public._dm_require_active_session(_actor_id, _session_id);
  IF _target_id IS NULL OR _target_id = _actor_id THEN RAISE EXCEPTION 'invalid_recipient'; END IF;

  _low := LEAST(_actor_id, _target_id);
  _high := GREATEST(_actor_id, _target_id);

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('dm_pair:' || _low::text || ':' || _high::text, 0)
  );

  INSERT INTO public.dm_blocks (blocker_id, blocked_id, reason, created_at)
  VALUES (_actor_id, _target_id, _clean_reason, _now)
  ON CONFLICT (blocker_id, blocked_id) DO NOTHING;

  UPDATE public.dm_threads
  SET status = 'blocked',
      updated_at = _now
  WHERE participant_low_id = _low
    AND participant_high_id = _high;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'blocked', true);
END;
$function$;

REVOKE ALL ON FUNCTION public.dm_block_user(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dm_block_user(uuid, uuid, uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.dm_unblock_user(
  _actor_id uuid,
  _session_id uuid,
  _target_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _now timestamptz := pg_catalog.now();
  _low uuid;
  _high uuid;
BEGIN
  PERFORM public._dm_require_enabled();
  PERFORM public._dm_require_active_session(_actor_id, _session_id);
  IF _target_id IS NULL OR _target_id = _actor_id THEN RAISE EXCEPTION 'invalid_recipient'; END IF;

  _low := LEAST(_actor_id, _target_id);
  _high := GREATEST(_actor_id, _target_id);

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('dm_pair:' || _low::text || ':' || _high::text, 0)
  );

  DELETE FROM public.dm_blocks
  WHERE blocker_id = _actor_id
    AND blocked_id = _target_id;

  IF NOT public._dm_pair_is_blocked(_actor_id, _target_id) THEN
    UPDATE public.dm_threads
    SET status = CASE
          WHEN accepted_at IS NOT NULL AND (rejected_at IS NULL OR accepted_at > rejected_at) THEN 'accepted'
          ELSE 'rejected'
        END,
        updated_at = _now
    WHERE participant_low_id = _low
      AND participant_high_id = _high
      AND status = 'blocked';
  END IF;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'blocked', false);
END;
$function$;

REVOKE ALL ON FUNCTION public.dm_unblock_user(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dm_unblock_user(uuid, uuid, uuid) TO service_role;

-- 13. Abuse reporting
CREATE OR REPLACE FUNCTION public.dm_submit_report(
  _actor_id uuid,
  _session_id uuid,
  _thread_id uuid,
  _message_id uuid DEFAULT NULL::uuid,
  _category text DEFAULT 'spam',
  _details text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _now timestamptz := pg_catalog.now();
  _thread public.dm_threads%ROWTYPE;
  _reported_id uuid;
  _excerpt text := NULL;
  _clean_details text := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(_details, '')), 1000), '');
  _cfg public.dm_rate_limit_config%ROWTYPE;
  _day_reports integer;
  _report_id uuid;
BEGIN
  _cfg := public._dm_require_enabled();
  PERFORM public._dm_require_active_session(_actor_id, _session_id);
  IF _category NOT IN ('spam', 'scam_fraud', 'harassment', 'impersonation', 'other') THEN
    RAISE EXCEPTION 'invalid_report_category';
  END IF;

  SELECT * INTO _thread FROM public.dm_threads t WHERE t.id = _thread_id;
  IF _thread.id IS NULL THEN RAISE EXCEPTION 'thread_not_found'; END IF;
  IF _actor_id NOT IN (_thread.participant_low_id, _thread.participant_high_id) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  _reported_id := CASE
    WHEN _actor_id = _thread.participant_low_id THEN _thread.participant_high_id
    ELSE _thread.participant_low_id
  END;

  IF _message_id IS NOT NULL THEN
    SELECT m.body
    INTO _excerpt
    FROM public.dm_messages m
    WHERE m.id = _message_id
      AND m.thread_id = _thread.id;
    IF _excerpt IS NULL THEN
      RAISE EXCEPTION 'invalid_message_reference';
    END IF;
  END IF;

  SELECT pg_catalog.count(*)::integer
  INTO _day_reports
  FROM public.dm_reports r
  WHERE r.reporter_id = _actor_id
    AND r.created_at > _now - interval '24 hours';
  IF _day_reports >= COALESCE(_cfg.max_reports_per_day, 10) THEN
    RAISE EXCEPTION 'rate_limit_reports';
  END IF;

  INSERT INTO public.dm_reports (
    reporter_id,
    reported_user_id,
    thread_id,
    message_id,
    category,
    details,
    message_excerpt,
    created_at
  )
  VALUES (
    _actor_id,
    _reported_id,
    _thread.id,
    _message_id,
    _category,
    _clean_details,
    _excerpt,
    _now
  )
  ON CONFLICT (reporter_id, thread_id, COALESCE(message_id, '00000000-0000-0000-0000-000000000000'::uuid))
    DO NOTHING
  RETURNING id INTO _report_id;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'report_id', _report_id,
    'duplicate', (_report_id IS NULL)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.dm_submit_report(uuid, uuid, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dm_submit_report(uuid, uuid, uuid, uuid, text, text) TO service_role;

-- 14. Admin-only audited abuse-report inspection (narrow report-scoped evidence only, never arbitrary DMs)
CREATE OR REPLACE FUNCTION public.admin_get_dm_report_evidence(
  _actor_user_id uuid,
  _report_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _rep public.dm_reports%ROWTYPE;
  _evidence jsonb := '[]'::jsonb;
BEGIN
  IF _actor_user_id IS NULL OR NOT public.has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT * INTO _rep FROM public.dm_reports r WHERE r.id = _report_id;
  IF _rep.id IS NULL THEN
    RAISE EXCEPTION 'report_not_found';
  END IF;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', sub.id,
        'sender_id', sub.sender_id,
        'body', sub.body,
        'referenced_trade_id', sub.referenced_trade_id,
        'created_at', sub.created_at
      )
      ORDER BY sub.created_at ASC, sub.id ASC
    ),
    '[]'::jsonb
  )
  INTO _evidence
  FROM (
    SELECT m.id, m.sender_id, m.body, m.referenced_trade_id, m.created_at
    FROM public.dm_messages m
    WHERE m.thread_id = _rep.thread_id
      AND (
        _rep.message_id IS NULL
        OR m.created_at <= (SELECT COALESCE(rm.created_at, _rep.created_at) FROM public.dm_messages rm WHERE rm.id = _rep.message_id)
      )
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT 10
  ) AS sub;

  PERFORM public.record_admin_audit(
    _actor_user_id,
    'dm.report.view',
    'dm_reports',
    _report_id::text,
    'success',
    pg_catalog.jsonb_build_object(
      'thread_id', _rep.thread_id,
      'category', _rep.category
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'report', pg_catalog.jsonb_build_object(
      'id', _rep.id,
      'reporter_id', _rep.reporter_id,
      'reported_user_id', _rep.reported_user_id,
      'thread_id', _rep.thread_id,
      'message_id', _rep.message_id,
      'category', _rep.category,
      'details', _rep.details,
      'message_excerpt', _rep.message_excerpt,
      'status', _rep.status,
      'created_at', _rep.created_at
    ),
    'context_messages', _evidence
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_get_dm_report_evidence(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_dm_report_evidence(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_resolve_dm_report(
  _actor_user_id uuid,
  _report_id uuid,
  _status text,
  _resolution_note text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _now timestamptz := pg_catalog.now();
  _clean_note text := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(_resolution_note, '')), 500), '');
  _rep public.dm_reports%ROWTYPE;
BEGIN
  IF _actor_user_id IS NULL OR NOT public.has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF _status NOT IN ('reviewing', 'resolved_action', 'dismissed') THEN
    RAISE EXCEPTION 'invalid_report_status';
  END IF;

  UPDATE public.dm_reports
  SET status = _status,
      reviewed_by = _actor_user_id,
      reviewed_at = _now,
      resolution_note = COALESCE(_clean_note, resolution_note)
  WHERE id = _report_id
  RETURNING * INTO _rep;

  IF _rep.id IS NULL THEN
    RAISE EXCEPTION 'report_not_found';
  END IF;

  PERFORM public.record_admin_audit(
    _actor_user_id,
    'dm.report.resolve',
    'dm_reports',
    _report_id::text,
    'success',
    pg_catalog.jsonb_build_object('status', _status)
  );

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'id', _rep.id,
    'status', _rep.status,
    'reviewed_at', _rep.reviewed_at
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_resolve_dm_report(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_resolve_dm_report(uuid, uuid, text, text) TO service_role;
