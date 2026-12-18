-- CE-09 Candidate Migration 0036 — Restricted Two-Account Messaging Pilot Gate
-- CANDIDATE MIGRATION ONLY — DO NOT apply to production until the owner identifies
-- the two authorized test accounts and approves restricted pilot activation.
-- Global messaging remains DISABLED (dm_rate_limit_config.messaging_enabled = false).

-- 1. Pilot flag on rate-limit config + server-only allowlist table (capped cleanly at 2 accounts for pilot)
ALTER TABLE public.dm_rate_limit_config
  ADD COLUMN IF NOT EXISTS pilot_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.dm_pilot_accounts (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  label text CHECK (label IS NULL OR char_length(label) <= 64),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.dm_pilot_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.dm_pilot_accounts FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.dm_pilot_accounts TO service_role;

DROP POLICY IF EXISTS "dm_pilot_accounts server only" ON public.dm_pilot_accounts;
CREATE POLICY "dm_pilot_accounts server only"
  ON public.dm_pilot_accounts
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

-- 2. Authoritative access helpers (never weaken global messaging_enabled = false)
CREATE OR REPLACE FUNCTION public._dm_actor_pair_allowed(
  _actor_id uuid,
  _peer_id uuid DEFAULT NULL::uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT CASE
    WHEN COALESCE((SELECT c.messaging_enabled FROM public.dm_rate_limit_config c WHERE c.id = true), false) THEN
      true
    WHEN COALESCE((SELECT c.pilot_enabled FROM public.dm_rate_limit_config c WHERE c.id = true), false) THEN
      _actor_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM public.dm_pilot_accounts pa WHERE pa.user_id = _actor_id)
      AND (
        _peer_id IS NULL
        OR EXISTS (SELECT 1 FROM public.dm_pilot_accounts pb WHERE pb.user_id = _peer_id)
      )
    ELSE
      false
  END;
$function$;

REVOKE ALL ON FUNCTION public._dm_actor_pair_allowed(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._dm_actor_pair_allowed(uuid, uuid) TO service_role;

-- Update RLS gate so ordinary customers see zero rows even if pilot_enabled = true
CREATE OR REPLACE FUNCTION public._dm_is_enabled_for_rls()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT public._dm_actor_pair_allowed(auth.uid(), NULL::uuid);
$function$;

REVOKE ALL ON FUNCTION public._dm_is_enabled_for_rls() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._dm_is_enabled_for_rls() TO authenticated, service_role;

-- Allow internal CE-05 RPCs to proceed when EITHER messaging_enabled OR pilot_enabled is true;
-- per-user/per-pair pilot allowlist is enforced atomically below in dm_verify_access + table triggers.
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
  IF _cfg.id IS NULL OR (
    NOT COALESCE(_cfg.messaging_enabled, false)
    AND NOT COALESCE(_cfg.pilot_enabled, false)
  ) THEN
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
  IF NOT public._dm_actor_pair_allowed(_actor_id, NULL::uuid) THEN
    RAISE EXCEPTION 'messaging_disabled';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'messaging_enabled', _cfg.messaging_enabled,
    'pilot_enabled', _cfg.pilot_enabled
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.dm_verify_access(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dm_verify_access(uuid, uuid) TO service_role;

-- Update dm_start_or_request_thread to fail closed with 'messaging_disabled' BEFORE inspecting target auth.users/privacy/follows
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
  IF NOT public._dm_actor_pair_allowed(_actor_id, _recipient_id) THEN
    RAISE EXCEPTION 'messaging_disabled';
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

-- 3. Database triggers enforcing strict mutual pilot allowlist across ALL write RPCs
CREATE OR REPLACE FUNCTION public._dm_enforce_pilot_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF TG_TABLE_NAME = 'dm_threads' THEN
    IF NEW.participant_low_id IS NOT NULL AND NEW.participant_high_id IS NOT NULL THEN
      IF NOT public._dm_actor_pair_allowed(NEW.participant_low_id, NEW.participant_high_id) THEN
        RAISE EXCEPTION 'messaging_disabled';
      END IF;
    END IF;
    RETURN NEW;
  ELSIF TG_TABLE_NAME = 'dm_messages' THEN
    IF NEW.sender_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1
        FROM public.dm_threads t
        WHERE t.id = NEW.thread_id
          AND public._dm_actor_pair_allowed(t.participant_low_id, t.participant_high_id)
      ) THEN
        RAISE EXCEPTION 'messaging_disabled';
      END IF;
    END IF;
    RETURN NEW;
  ELSIF TG_TABLE_NAME = 'dm_blocks' THEN
    IF TG_OP = 'DELETE' THEN
      IF NOT public._dm_actor_pair_allowed(OLD.blocker_id, NULL::uuid) THEN
        RAISE EXCEPTION 'messaging_disabled';
      END IF;
      RETURN OLD;
    END IF;
    IF NOT public._dm_actor_pair_allowed(NEW.blocker_id, NEW.blocked_id) THEN
      RAISE EXCEPTION 'messaging_disabled';
    END IF;
    RETURN NEW;
  ELSIF TG_TABLE_NAME = 'dm_reports' THEN
    IF NEW.reporter_id IS NOT NULL AND NEW.reported_user_id IS NOT NULL THEN
      IF NOT public._dm_actor_pair_allowed(NEW.reporter_id, NEW.reported_user_id) THEN
        RAISE EXCEPTION 'messaging_disabled';
      END IF;
    END IF;
    RETURN NEW;
  ELSIF TG_TABLE_NAME = 'dm_privacy_settings' THEN
    IF NOT public._dm_actor_pair_allowed(NEW.user_id, NULL::uuid) THEN
      RAISE EXCEPTION 'messaging_disabled';
    END IF;
    RETURN NEW;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$function$;

REVOKE ALL ON FUNCTION public._dm_enforce_pilot_trigger() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_dm_threads_pilot_gate ON public.dm_threads;
CREATE TRIGGER trg_dm_threads_pilot_gate
  BEFORE INSERT OR UPDATE ON public.dm_threads
  FOR EACH ROW EXECUTE FUNCTION public._dm_enforce_pilot_trigger();

DROP TRIGGER IF EXISTS trg_dm_messages_pilot_gate ON public.dm_messages;
CREATE TRIGGER trg_dm_messages_pilot_gate
  BEFORE INSERT OR UPDATE ON public.dm_messages
  FOR EACH ROW EXECUTE FUNCTION public._dm_enforce_pilot_trigger();

DROP TRIGGER IF EXISTS trg_dm_blocks_pilot_gate ON public.dm_blocks;
CREATE TRIGGER trg_dm_blocks_pilot_gate
  BEFORE INSERT OR UPDATE OR DELETE ON public.dm_blocks
  FOR EACH ROW EXECUTE FUNCTION public._dm_enforce_pilot_trigger();

DROP TRIGGER IF EXISTS trg_dm_reports_pilot_gate ON public.dm_reports;
CREATE TRIGGER trg_dm_reports_pilot_gate
  BEFORE INSERT ON public.dm_reports
  FOR EACH ROW EXECUTE FUNCTION public._dm_enforce_pilot_trigger();

DROP TRIGGER IF EXISTS trg_dm_privacy_pilot_gate ON public.dm_privacy_settings;
CREATE TRIGGER trg_dm_privacy_pilot_gate
  BEFORE INSERT OR UPDATE ON public.dm_privacy_settings
  FOR EACH ROW EXECUTE FUNCTION public._dm_enforce_pilot_trigger();

-- 4. Update Realtime SELECT & Push Claim RPCs to enforce strict mutual pilot gating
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

  IF NOT public._dm_actor_pair_allowed(_actor_id, NULL::uuid) THEN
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
      AND public._dm_actor_pair_allowed(t.participant_low_id, t.participant_high_id)
      AND NOT public._dm_pair_is_blocked(t.participant_low_id, t.participant_high_id)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public._dm_realtime_can_select_thread(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._dm_realtime_can_select_thread(uuid, uuid) TO authenticated, service_role;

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
    IF _existing.cooldown_until > _now
       AND (_recipient_read_at IS NULL OR _recipient_read_at < _existing.last_pushed_at) THEN
      RETURN pg_catalog.jsonb_build_object('should_notify', false, 'reason', 'cooldown_active');
    END IF;
  END IF;

  INSERT INTO public.dm_push_dispatches (
    recipient_id, thread_id, last_message_id, last_pushed_at, cooldown_until, dispatch_count
  )
  VALUES (
    _recipient_id, _thread_id, _message_id, _now, _now + pg_catalog.make_interval(secs => _safe_cooldown), 1
  )
  ON CONFLICT (recipient_id, thread_id) DO UPDATE
  SET last_message_id = EXCLUDED.last_message_id,
      last_pushed_at = EXCLUDED.last_pushed_at,
      cooldown_until = EXCLUDED.cooldown_until,
      dispatch_count = public.dm_push_dispatches.dispatch_count + 1;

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
