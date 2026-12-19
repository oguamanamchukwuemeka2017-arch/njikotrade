-- Option B: Community Messaging Accessibility Correction (Migration 0039)
-- Changes ONLY the unconfigured default / missing-row fallback from 'followers' to 'everyone'
-- so ordinary traders can reach unfamiliar traders via Message Requests (1-message cap until accepted).
-- Preserves all explicitly saved dm_privacy_settings rows ('followers', 'following', 'nobody', 'everyone').
-- Preserves all blocking, anti-spam limits, rejection cooldowns, trade references, and pilot compatibility.

ALTER TABLE public.dm_privacy_settings
  ALTER COLUMN allow_messages_from SET DEFAULT 'everyone';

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
  _pref text := 'everyone';
  _recipient_follows_actor boolean := false;
  _actor_follows_recipient boolean := false;
  _initial_status text := 'pending';
  _new_hr integer;
  _new_day integer;
  _msg_min integer;
  _msg_day integer;
  _pending_msgs integer;
  _pair_allowed boolean := true;
BEGIN
  _cfg := public._dm_require_enabled();
  PERFORM public._dm_require_active_session(_actor_id, _session_id);

  IF _recipient_id IS NULL OR _recipient_id = _actor_id THEN
    RAISE EXCEPTION 'invalid_recipient';
  END IF;

  IF pg_catalog.to_regprocedure('public._dm_actor_pair_allowed(uuid,uuid)') IS NOT NULL THEN
    EXECUTE 'SELECT public._dm_actor_pair_allowed($1, $2)'
      INTO _pair_allowed
      USING _actor_id, _recipient_id;
    IF NOT COALESCE(_pair_allowed, false) THEN
      RAISE EXCEPTION 'messaging_disabled';
    END IF;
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
    _pref := COALESCE(_pref, 'everyone');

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
