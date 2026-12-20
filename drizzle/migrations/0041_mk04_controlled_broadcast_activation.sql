-- MK-04 Controlled Official Broadcast Activation
-- Adds database-backed emergency broadcast kill switch, immutable test_mode protection,
-- strict reactivation non-transactional enforcement, and live kill-switch verification in
-- admin_deliver_official_message. Does NOT create or send any campaign automatically.

-- 1. Emergency Broadcast Kill Switch on singleton dm_rate_limit_config
ALTER TABLE public.dm_rate_limit_config
  ADD COLUMN IF NOT EXISTS official_broadcasts_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS official_broadcasts_paused_reason text,
  ADD COLUMN IF NOT EXISTS official_broadcasts_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS official_broadcasts_updated_by uuid;

-- 2. Enforce that reactivation campaigns can never be marked essential transactional
ALTER TABLE public.admin_campaigns
  DROP CONSTRAINT IF EXISTS admin_campaigns_reactivation_not_transactional;
ALTER TABLE public.admin_campaigns
  ADD CONSTRAINT admin_campaigns_reactivation_not_transactional
  CHECK (NOT (kind = 'reactivation' AND is_transactional = true));

-- 3. Prevent test campaigns (test_mode = true) from ever being flipped into live campaigns
CREATE OR REPLACE FUNCTION public.guard_campaign_test_mode_immutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF OLD.test_mode = true AND NEW.test_mode = false THEN
    RAISE EXCEPTION 'test_campaign_cannot_become_live';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_guard_campaign_test_mode_immutable ON public.admin_campaigns;
CREATE TRIGGER trg_guard_campaign_test_mode_immutable
  BEFORE UPDATE ON public.admin_campaigns
  FOR EACH ROW EXECUTE FUNCTION public.guard_campaign_test_mode_immutable();

-- 4. Admin-only service_role RPC to toggle the emergency kill switch immediately
CREATE OR REPLACE FUNCTION public.admin_set_official_broadcasts_enabled(
  _admin_id uuid,
  _enabled boolean,
  _reason text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _now timestamptz := pg_catalog.now();
  _clean_reason text := NULLIF(pg_catalog.btrim(COALESCE(_reason, '')), '');
BEGIN
  IF NOT public.has_role(_admin_id, 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  UPDATE public.dm_rate_limit_config
  SET official_broadcasts_enabled = _enabled,
      official_broadcasts_paused_reason = CASE WHEN _enabled THEN NULL ELSE COALESCE(_clean_reason, 'Emergency pause activated by administrator') END,
      official_broadcasts_updated_at = _now,
      official_broadcasts_updated_by = _admin_id,
      updated_at = _now
  WHERE id = true;

  RETURN pg_catalog.jsonb_build_object(
    'official_broadcasts_enabled', _enabled,
    'reason', CASE WHEN _enabled THEN NULL ELSE COALESCE(_clean_reason, 'Emergency pause activated by administrator') END,
    'updated_at', _now
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_set_official_broadcasts_enabled(uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_official_broadcasts_enabled(uuid, boolean, text) TO service_role;

-- 5. Update admin_deliver_official_message to enforce DB kill switch + campaign guards atomically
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
  _campaign public.admin_campaigns%ROWTYPE;
  _kill_switch_open boolean := false;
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
  IF pg_catalog.char_length(_clean_body) < 1 OR pg_catalog.char_length(_body) > 1000 THEN
    RAISE EXCEPTION 'invalid_message_length';
  END IF;

  SELECT *
  INTO _campaign
  FROM public.admin_campaigns c
  WHERE c.id = _campaign_id
  FOR SHARE;

  IF _campaign.id IS NULL THEN
    RAISE EXCEPTION 'campaign_not_found';
  END IF;
  IF _campaign.status = 'cancelled' THEN
    RAISE EXCEPTION 'campaign_cancelled';
  END IF;
  IF _campaign.kind = 'reactivation' AND _category = 'service' THEN
    RAISE EXCEPTION 'reactivation_cannot_be_transactional';
  END IF;

  IF NOT COALESCE(_campaign.test_mode, true) THEN
    SELECT COALESCE(cfg.official_broadcasts_enabled, false)
    INTO _kill_switch_open
    FROM public.dm_rate_limit_config cfg
    WHERE cfg.id = true;

    IF NOT COALESCE(_kill_switch_open, false) THEN
      RAISE EXCEPTION 'official_broadcasts_kill_switch_active';
    END IF;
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
      _cap_hours := COALESCE(_campaign.frequency_cap_hours, 0);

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
