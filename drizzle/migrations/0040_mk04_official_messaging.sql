-- MK-04: Dedicated @njikotrade_official Account, Reserved Gold Verification Badge,
-- Database-Level Broadcast Deduplication, Aggregate Read/Reply Stats, and Official Admin Replies.
-- Live 933-customer broadcasts remain LOCKED by test_mode=true + OFFICIAL_BROADCASTS_ENABLED gate.

-- 1. Protected Official Identity on profiles + profiles_public
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS is_official boolean NOT NULL DEFAULT false;

-- Replace profiles_public keeping existing column order identical and appending is_official
CREATE OR REPLACE VIEW public.profiles_public AS
  SELECT
    id,
    handle,
    display_name,
    avatar_url,
    followers_count,
    following_count,
    win_rate,
    roi,
    max_drawdown,
    settled_trades,
    unresolved_trades,
    created_at,
    is_official
  FROM public.profiles;

REVOKE ALL ON public.profiles_public FROM PUBLIC;
GRANT SELECT ON public.profiles_public TO anon, authenticated, service_role;

-- Prevent non-service-role actors from claiming official flag or spoofing reserved official handles/names.
-- Preserves all pre-existing customer accounts unchanged unless they attempt a new conflicting edit.
CREATE OR REPLACE FUNCTION public.guard_official_profile_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  _jwt_role text := COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '');
  _clean_handle text := pg_catalog.lower(pg_catalog.btrim(COALESCE(NEW.handle, '')));
  _clean_name text := pg_catalog.lower(pg_catalog.btrim(COALESCE(NEW.display_name, '')));
  _reserved_handle boolean := _clean_handle IN ('njikotrade_official', 'njikotradeofficial', 'official_njikotrade', 'officialnjikotrade');
  _reserved_name boolean := _clean_name LIKE '%njikotrade official%' OR _clean_name LIKE '%official njikotrade%';
  _is_privileged boolean := (
    _jwt_role = 'service_role'
    OR (current_user IN ('service_role', 'postgres', 'supabase_admin') AND _jwt_role NOT IN ('authenticated', 'anon'))
  );
BEGIN
  IF _is_privileged THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF COALESCE(NEW.is_official, false) THEN
      RAISE EXCEPTION 'official_badge_protected';
    END IF;
    IF _reserved_handle OR _reserved_name THEN
      RAISE EXCEPTION 'official_identity_reserved';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.is_official IS DISTINCT FROM OLD.is_official OR COALESCE(NEW.is_official, false) THEN
    RAISE EXCEPTION 'official_badge_protected';
  END IF;

  IF (NEW.handle IS DISTINCT FROM OLD.handle AND _reserved_handle)
     OR (NEW.display_name IS DISTINCT FROM OLD.display_name AND _reserved_name) THEN
    RAISE EXCEPTION 'official_identity_reserved';
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_guard_official_profile_fields ON public.profiles;
CREATE TRIGGER trg_guard_official_profile_fields
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_official_profile_fields();

-- 2. Seed dedicated @njikotrade_official account (non-loginable system brand account)
INSERT INTO auth.users (
  id,
  aud,
  role,
  email,
  email_confirmed_at,
  raw_app_meta_data,
  raw_user_meta_data,
  created_at,
  updated_at,
  is_sso_user,
  is_anonymous
)
VALUES (
  '00000000-0000-4000-8000-000000000001'::uuid,
  'authenticated',
  'authenticated',
  'official@njikotrade.com',
  pg_catalog.now(),
  '{"provider":"system","providers":[]}'::jsonb,
  '{"handle":"njikotrade_official","display_name":"NjikoTrade Official","avatar_url":"/icon-192.png"}'::jsonb,
  pg_catalog.now(),
  pg_catalog.now(),
  false,
  false
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.profiles (
  id,
  handle,
  display_name,
  avatar_url,
  credits,
  signup_bonus_claimed,
  free_scans_remaining,
  onboarding_free_scans_granted,
  onboarding_free_scans_used,
  is_official
)
VALUES (
  '00000000-0000-4000-8000-000000000001'::uuid,
  'njikotrade_official',
  'NjikoTrade Official',
  '/icon-192.png',
  0,
  false,
  0,
  0,
  0,
  true
)
ON CONFLICT (id) DO UPDATE SET
  handle = 'njikotrade_official',
  display_name = 'NjikoTrade Official',
  avatar_url = '/icon-192.png',
  is_official = true;

-- 3. Extend DM & Campaign schema for Official Channel, Deduplication, Muting, Read & Reply Stats
ALTER TABLE public.dm_threads
  ADD COLUMN IF NOT EXISTS low_deleted boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS high_deleted boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_official_channel boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS last_official_campaign_id uuid;

ALTER TABLE public.dm_messages
  ADD COLUMN IF NOT EXISTS announcement_campaign_id uuid,
  ADD COLUMN IF NOT EXISTS announcement_category text;

ALTER TABLE public.dm_messages
  DROP CONSTRAINT IF EXISTS dm_messages_announcement_category_check;
ALTER TABLE public.dm_messages
  ADD CONSTRAINT dm_messages_announcement_category_check
  CHECK (announcement_category IS NULL OR announcement_category IN ('service', 'promotional'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_dm_messages_campaign_thread
  ON public.dm_messages (announcement_campaign_id, thread_id)
  WHERE announcement_campaign_id IS NOT NULL;

ALTER TABLE public.dm_privacy_settings
  ADD COLUMN IF NOT EXISTS official_announcements_muted boolean NOT NULL DEFAULT false;

ALTER TABLE public.admin_campaigns
  DROP CONSTRAINT IF EXISTS admin_campaigns_channel_check;
ALTER TABLE public.admin_campaigns
  ADD CONSTRAINT admin_campaigns_channel_check
  CHECK (channel IN ('email', 'push', 'in_app', 'official_dm'));

ALTER TABLE public.admin_campaigns
  ADD COLUMN IF NOT EXISTS confirmed_send_by uuid,
  ADD COLUMN IF NOT EXISTS confirmed_send_at timestamptz,
  ADD COLUMN IF NOT EXISTS confirmation_phrase text,
  ADD COLUMN IF NOT EXISTS sent_at timestamptz;

ALTER TABLE public.admin_campaign_deliveries
  ADD COLUMN IF NOT EXISTS thread_id uuid,
  ADD COLUMN IF NOT EXISTS message_id uuid,
  ADD COLUMN IF NOT EXISTS read_at timestamptz,
  ADD COLUMN IF NOT EXISTS replied_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS uq_admin_campaign_deliveries_campaign_user
  ON public.admin_campaign_deliveries (campaign_id, user_id);

-- 4. Update DM RPCs cleanly: allow official account inquiries directly in Inbox and track official read/reply metrics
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
  _recipient_is_official boolean := false;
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

  SELECT COALESCE(p.is_official, false)
  INTO _recipient_is_official
  FROM public.profiles p
  WHERE p.id = _recipient_id;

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
      IF _actor_id = _thread.recipient_id OR _recipient_is_official THEN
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
    IF NOT _recipient_is_official THEN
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

    _initial_status := CASE WHEN (_recipient_follows_actor OR _recipient_is_official) THEN 'accepted' ELSE 'pending' END;

    INSERT INTO public.dm_threads (
      participant_low_id,
      participant_high_id,
      initiator_id,
      recipient_id,
      status,
      is_official_channel,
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
      _recipient_is_official,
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

  IF COALESCE(_thread.is_official_channel, false)
     AND _actor_id <> '00000000-0000-4000-8000-000000000001'::uuid THEN
    UPDATE public.admin_campaign_deliveries d
    SET read_at = COALESCE(d.read_at, _now)
    WHERE d.thread_id = _thread.id
      AND d.user_id = _actor_id
      AND d.status = 'sent'
      AND d.read_at IS NULL;
  END IF;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'read_at', _now);
END;
$function$;

REVOKE ALL ON FUNCTION public.dm_mark_thread_read(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dm_mark_thread_read(uuid, uuid, uuid) TO service_role;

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

  IF COALESCE(_thread.is_official_channel, false)
     AND _actor_id <> '00000000-0000-4000-8000-000000000001'::uuid THEN
    UPDATE public.admin_campaign_deliveries d
    SET replied_at = COALESCE(d.replied_at, _now)
    WHERE d.thread_id = _thread.id
      AND d.user_id = _actor_id
      AND d.status = 'sent'
      AND d.replied_at IS NULL;
  END IF;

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

-- 5. Atomic Official Campaign Delivery RPC (service_role only, DB-level dedup + consent/block/mute guards)
CREATE OR REPLACE FUNCTION public.admin_deliver_official_message(
  _campaign_id uuid,
  _recipient_id uuid,
  _body text,
  _category text,
  _idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _official_id CONSTANT uuid := '00000000-0000-4000-8000-000000000001'::uuid;
  _now timestamptz := pg_catalog.now();
  _low uuid;
  _high uuid;
  _clean_body text := pg_catalog.btrim(COALESCE(_body, ''));
  _thread public.dm_threads%ROWTYPE;
  _msg_id uuid;
  _opt_out boolean := false;
  _muted boolean := false;
  _cap_hours integer := 0;
  _skip_reason text := NULL;
BEGIN
  IF _campaign_id IS NULL OR _recipient_id IS NULL OR _recipient_id = _official_id THEN
    RAISE EXCEPTION 'invalid_official_delivery_args';
  END IF;
  IF _category NOT IN ('service', 'promotional') THEN
    RAISE EXCEPTION 'invalid_announcement_category';
  END IF;
  IF pg_catalog.char_length(_clean_body) < 1 OR pg_catalog.char_length(_clean_body) > 1000 THEN
    RAISE EXCEPTION 'invalid_message_length';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = _official_id AND p.is_official = true) THEN
    RAISE EXCEPTION 'official_account_missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = _recipient_id) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'skipped', 'skip_reason', 'recipient_not_found');
  END IF;

  -- DB-level broadcast dedup guard
  IF EXISTS (
    SELECT 1 FROM public.admin_campaign_deliveries d
    WHERE d.campaign_id = _campaign_id AND d.user_id = _recipient_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('status', 'duplicate', 'deduplicated', true);
  END IF;

  _low := LEAST(_official_id, _recipient_id);
  _high := GREATEST(_official_id, _recipient_id);

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('dm_pair:' || _low::text || ':' || _high::text, 0)
  );

  IF public._dm_pair_is_blocked(_official_id, _recipient_id) THEN
    _skip_reason := 'blocked_official';
  END IF;

  IF _skip_reason IS NULL AND _category = 'promotional' THEN
    SELECT COALESCE(p.marketing_opt_out, false)
    INTO _opt_out
    FROM public.profiles p
    WHERE p.id = _recipient_id;

    SELECT COALESCE(s.official_announcements_muted, false)
    INTO _muted
    FROM public.dm_privacy_settings s
    WHERE s.user_id = _recipient_id;

    IF _opt_out THEN
      _skip_reason := 'marketing_opt_out';
    ELSIF _muted THEN
      _skip_reason := 'official_muted';
    ELSE
      SELECT COALESCE(c.frequency_cap_hours, 0)
      INTO _cap_hours
      FROM public.admin_campaigns c
      WHERE c.id = _campaign_id;

      IF _cap_hours > 0 AND EXISTS (
        SELECT 1
        FROM public.admin_campaign_deliveries prev
        WHERE prev.user_id = _recipient_id
          AND prev.channel = 'official_dm'
          AND prev.status = 'sent'
          AND prev.campaign_id <> _campaign_id
          AND prev.created_at >= (_now - pg_catalog.make_interval(hours => _cap_hours))
      ) THEN
        _skip_reason := 'frequency_cap';
      END IF;
    END IF;
  END IF;

  IF _skip_reason IS NOT NULL THEN
    INSERT INTO public.admin_campaign_deliveries (
      campaign_id, user_id, channel, status, skip_reason, idempotency_key, created_at
    )
    VALUES (
      _campaign_id, _recipient_id, 'official_dm', 'skipped', _skip_reason, _idempotency_key, _now
    )
    ON CONFLICT DO NOTHING;
    RETURN pg_catalog.jsonb_build_object('status', 'skipped', 'skip_reason', _skip_reason);
  END IF;

  SELECT *
  INTO _thread
  FROM public.dm_threads t
  WHERE t.participant_low_id = _low
    AND t.participant_high_id = _high
  FOR UPDATE;

  IF _thread.id IS NOT NULL THEN
    IF _thread.status = 'blocked' THEN
      INSERT INTO public.admin_campaign_deliveries (
        campaign_id, user_id, channel, status, skip_reason, idempotency_key, created_at
      )
      VALUES (
        _campaign_id, _recipient_id, 'official_dm', 'skipped', 'blocked_official', _idempotency_key, _now
      )
      ON CONFLICT DO NOTHING;
      RETURN pg_catalog.jsonb_build_object('status', 'skipped', 'skip_reason', 'blocked_official');
    END IF;

    UPDATE public.dm_threads
    SET is_official_channel = true,
        status = 'accepted',
        accepted_at = COALESCE(accepted_at, _now),
        last_official_campaign_id = _campaign_id,
        updated_at = _now
    WHERE id = _thread.id
    RETURNING * INTO _thread;
  ELSE
    INSERT INTO public.dm_threads (
      participant_low_id,
      participant_high_id,
      initiator_id,
      recipient_id,
      status,
      is_official_channel,
      last_official_campaign_id,
      accepted_at,
      created_at,
      updated_at
    )
    VALUES (
      _low,
      _high,
      _official_id,
      _recipient_id,
      'accepted',
      true,
      _campaign_id,
      _now,
      _now,
      _now
    )
    RETURNING * INTO _thread;
  END IF;

  INSERT INTO public.dm_messages (
    thread_id,
    sender_id,
    body,
    announcement_campaign_id,
    announcement_category,
    created_at
  )
  VALUES (
    _thread.id,
    _official_id,
    _clean_body,
    _campaign_id,
    _category,
    _now
  )
  ON CONFLICT (announcement_campaign_id, thread_id) WHERE announcement_campaign_id IS NOT NULL DO NOTHING
  RETURNING id INTO _msg_id;

  IF _msg_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('status', 'duplicate', 'deduplicated', true, 'thread_id', _thread.id);
  END IF;

  UPDATE public.dm_threads
  SET last_message_id = _msg_id,
      last_message_at = _now,
      last_message_sender_id = _official_id,
      updated_at = _now,
      low_last_read_at = CASE WHEN _official_id = _low THEN _now ELSE low_last_read_at END,
      high_last_read_at = CASE WHEN _official_id = _high THEN _now ELSE high_last_read_at END
  WHERE id = _thread.id;

  INSERT INTO public.admin_campaign_deliveries (
    campaign_id, user_id, channel, status, idempotency_key, thread_id, message_id, sent_at, created_at
  )
  VALUES (
    _campaign_id, _recipient_id, 'official_dm', 'sent', _idempotency_key, _thread.id, _msg_id, _now, _now
  )
  ON CONFLICT DO NOTHING;

  RETURN pg_catalog.jsonb_build_object(
    'status', 'sent',
    'thread_id', _thread.id,
    'message_id', _msg_id,
    'deduplicated', false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_deliver_official_message(uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_deliver_official_message(uuid, uuid, text, text, text) TO service_role;

-- 6. Admin Official Inbox Reply RPC (replies from @njikotrade_official to a customer's official thread)
CREATE OR REPLACE FUNCTION public.admin_reply_official_thread(
  _admin_id uuid,
  _thread_id uuid,
  _body text,
  _client_msg_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _official_id CONSTANT uuid := '00000000-0000-4000-8000-000000000001'::uuid;
  _now timestamptz := pg_catalog.now();
  _clean_body text := pg_catalog.btrim(COALESCE(_body, ''));
  _thread public.dm_threads%ROWTYPE;
  _customer_id uuid;
  _existing_msg public.dm_messages%ROWTYPE;
  _msg_id uuid;
BEGIN
  IF NOT public.has_role(_admin_id, 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF pg_catalog.char_length(_clean_body) < 1 OR pg_catalog.char_length(_clean_body) > 1000 THEN
    RAISE EXCEPTION 'invalid_message_length';
  END IF;

  SELECT * INTO _thread FROM public.dm_threads t WHERE t.id = _thread_id FOR UPDATE;
  IF _thread.id IS NULL OR NOT COALESCE(_thread.is_official_channel, false) THEN
    RAISE EXCEPTION 'thread_not_found';
  END IF;

  _customer_id := CASE
    WHEN _thread.participant_low_id = _official_id THEN _thread.participant_high_id
    ELSE _thread.participant_low_id
  END;

  IF _customer_id IS NULL OR public._dm_pair_is_blocked(_official_id, _customer_id) OR _thread.status = 'blocked' THEN
    RAISE EXCEPTION 'messaging_unavailable';
  END IF;

  IF _client_msg_id IS NOT NULL THEN
    SELECT * INTO _existing_msg
    FROM public.dm_messages m
    WHERE m.thread_id = _thread.id AND m.sender_id = _official_id AND m.client_msg_id = _client_msg_id;
    IF _existing_msg.id IS NOT NULL THEN
      RETURN pg_catalog.jsonb_build_object(
        'thread_id', _thread.id,
        'message_id', _existing_msg.id,
        'customer_id', _customer_id,
        'deduplicated', true
      );
    END IF;
  END IF;

  INSERT INTO public.dm_messages (
    thread_id, sender_id, body, client_msg_id, created_at
  )
  VALUES (
    _thread.id, _official_id, _clean_body, _client_msg_id, _now
  )
  RETURNING id INTO _msg_id;

  UPDATE public.dm_threads
  SET last_message_id = _msg_id,
      last_message_at = _now,
      last_message_sender_id = _official_id,
      updated_at = _now,
      low_last_read_at = CASE WHEN _official_id = _thread.participant_low_id THEN _now ELSE low_last_read_at END,
      high_last_read_at = CASE WHEN _official_id = _thread.participant_high_id THEN _now ELSE high_last_read_at END
  WHERE id = _thread.id;

  RETURN pg_catalog.jsonb_build_object(
    'thread_id', _thread.id,
    'message_id', _msg_id,
    'customer_id', _customer_id,
    'deduplicated', false
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_reply_official_thread(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reply_official_thread(uuid, uuid, text, uuid) TO service_role;
