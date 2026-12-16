-- Migration 0031: Authoritative Session Fencing & Atomic Native Push Registration
-- Candidate local migration (DO NOT APPLY TO PRODUCTION WITHOUT EXPLICIT APPROVAL).
-- Preserves all existing customer records, notification preferences, Web Push,
-- iPhone PWA subscriptions, Cron Worker schedules, and Master Prompt v39.0.

-- 1. Track authoritative session ownership and monotonic per-session attempt sequence
ALTER TABLE public.native_push_devices
  ADD COLUMN IF NOT EXISTS active_session_id uuid,
  ADD COLUMN IF NOT EXISTS registration_seq bigint NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_native_push_devices_active_session
  ON public.native_push_devices (active_session_id)
  WHERE is_active = true AND active_session_id IS NOT NULL;

-- 2. Durable per-(session_id, device_id) fencing table:
--    - Keyed on (session_id, device_id) so a timeout or token reassignment on device A
--      never invalidates an unrelated legitimate device B belonging to the same customer.
--    - Allows sign-out / timeout fencing even before any native_push_devices row exists
--      (zero fake FCM tokens) and keeps fences across repeated A -> B -> C switches.
CREATE TABLE IF NOT EXISTS public.native_push_session_fences (
  session_id uuid NOT NULL,
  device_id text NOT NULL,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  revoked boolean NOT NULL DEFAULT false,
  revoked_reason text,
  revoked_at timestamptz,
  fenced_before_seq bigint NOT NULL DEFAULT 0,
  last_registered_seq bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, device_id)
);

CREATE INDEX IF NOT EXISTS idx_native_push_session_fences_user
  ON public.native_push_session_fences (user_id, updated_at DESC);

ALTER TABLE public.native_push_session_fences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.native_push_session_fences FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.native_push_session_fences TO service_role;

DROP POLICY IF EXISTS "native_push_session_fences server only" ON public.native_push_session_fences;
CREATE POLICY "native_push_session_fences server only"
  ON public.native_push_session_fences
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

-- 3. Atomic registration + authoritative auth.sessions verification + token reassignment
--    Hardened SET search_path = '' with fully schema-qualified identifiers.
--    Strict lock hierarchy: dev -> fcm -> auth.sessions -> native_push_devices (ORDER BY id) -> native_push_session_fences (ORDER BY session_id, device_id)
CREATE OR REPLACE FUNCTION public.register_native_push_device_fenced(
  p_user_id uuid,
  p_session_id uuid,
  p_platform text,
  p_device_id text,
  p_fcm_token text,
  p_app_version text DEFAULT NULL,
  p_attempt_seq bigint DEFAULT 1
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _now timestamptz := pg_catalog.now();
  _clean_device text := pg_catalog.btrim(COALESCE(p_device_id, ''));
  _clean_token text := pg_catalog.btrim(COALESCE(p_fcm_token, ''));
  _seq bigint := GREATEST(COALESCE(p_attempt_seq, 1), 1);
  _session_valid boolean := false;
  _fence public.native_push_session_fences%ROWTYPE;
  _displaced RECORD;
  _notif_enabled boolean := true;
  _mkt_enabled boolean := false;
  _row public.native_push_devices%ROWTYPE;
BEGIN
  IF p_user_id IS NULL OR p_session_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'session_missing');
  END IF;

  IF pg_catalog.length(_clean_device) < 2 OR pg_catalog.length(_clean_token) < 10 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'invalid_device_payload');
  END IF;

  IF p_platform NOT IN ('android', 'ios', 'web') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'invalid_platform');
  END IF;

  -- Tier 1 & 2 advisory locks: dev -> fcm
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('native_push_dev:' || _clean_device, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('native_push_fcm:' || _clean_token, 0));

  -- Tier 3: Authoritative auth.sessions verification with FOR SHARE so concurrent session deletion/expiry blocks & re-evaluates cleanly
  PERFORM 1
  FROM auth.sessions s
  WHERE s.id = p_session_id
    AND s.user_id = p_user_id
    AND (s.not_after IS NULL OR s.not_after > _now)
  FOR SHARE;

  _session_valid := FOUND;

  IF NOT _session_valid THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'session_revoked');
  END IF;

  -- Tier 4: Lock any potentially affected device rows in deterministic id order
  PERFORM d.id
  FROM public.native_push_devices d
  WHERE (d.fcm_token = _clean_token AND d.is_active = true AND (d.user_id <> p_user_id OR d.device_id <> _clean_device))
     OR (d.user_id = p_user_id AND d.device_id = _clean_device)
  ORDER BY d.id
  FOR UPDATE;

  -- Tier 5: Ensure caller fence row exists, then lock all affected (session_id, device_id) fences in deterministic order
  INSERT INTO public.native_push_session_fences (session_id, device_id, user_id, updated_at)
  VALUES (p_session_id, _clean_device, p_user_id, _now)
  ON CONFLICT (session_id, device_id) DO NOTHING;

  FOR _displaced IN
    SELECT DISTINCT d.active_session_id AS sess_id, d.device_id AS dev_id, d.user_id AS uid
    FROM public.native_push_devices d
    WHERE d.fcm_token = _clean_token
      AND d.is_active = true
      AND d.active_session_id IS NOT NULL
      AND (d.user_id <> p_user_id OR d.device_id <> _clean_device)
      AND NOT (d.active_session_id = p_session_id AND d.device_id = _clean_device)
    ORDER BY d.active_session_id, d.device_id
  LOOP
    INSERT INTO public.native_push_session_fences (session_id, device_id, user_id, updated_at)
    VALUES (_displaced.sess_id, _displaced.dev_id, _displaced.uid, _now)
    ON CONFLICT (session_id, device_id) DO NOTHING;
  END LOOP;

  -- Lock caller fence and any displaced fences in deterministic PK order
  PERFORM f.session_id, f.device_id
  FROM public.native_push_session_fences f
  WHERE (f.session_id = p_session_id AND f.device_id = _clean_device)
     OR EXISTS (
       SELECT 1
       FROM public.native_push_devices d
       WHERE d.fcm_token = _clean_token
         AND d.is_active = true
         AND d.active_session_id = f.session_id
         AND d.device_id = f.device_id
         AND (d.user_id <> p_user_id OR d.device_id <> _clean_device)
     )
  ORDER BY f.session_id, f.device_id
  FOR UPDATE;

  SELECT *
  INTO _fence
  FROM public.native_push_session_fences f
  WHERE f.session_id = p_session_id
    AND f.device_id = _clean_device;

  IF _fence.user_id <> p_user_id THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'session_user_mismatch');
  END IF;

  IF _fence.revoked THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', COALESCE(_fence.revoked_reason, 'session_revoked'));
  END IF;

  IF _seq <= _fence.fenced_before_seq OR _seq <= _fence.last_registered_seq THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'reason', 'stale_registration_attempt');
  END IF;

  -- Permanently fence displaced active (session_id, device_id) bindings that held the same FCM token
  UPDATE public.native_push_session_fences f
  SET revoked = true,
      revoked_reason = 'token_reassigned',
      revoked_at = COALESCE(f.revoked_at, _now),
      updated_at = _now
  FROM public.native_push_devices d
  WHERE d.fcm_token = _clean_token
    AND d.is_active = true
    AND d.active_session_id IS NOT NULL
    AND (d.user_id <> p_user_id OR d.device_id <> _clean_device)
    AND f.session_id = d.active_session_id
    AND f.device_id = d.device_id
    AND NOT (f.session_id = p_session_id AND f.device_id = _clean_device)
    AND f.revoked = false;

  -- Deactivate any stale binding holding the same active FCM token
  UPDATE public.native_push_devices d
  SET is_active = false,
      active_session_id = NULL,
      invalidated_reason = 'token_reassigned',
      updated_at = _now
  WHERE d.fcm_token = _clean_token
    AND d.is_active = true
    AND (d.user_id <> p_user_id OR d.device_id <> _clean_device);

  -- Read authoritative notification preferences
  SELECT
    COALESCE(p.auto_scan_reminders, true),
    (COALESCE(p.marketing_push_opt_in, false) AND NOT COALESCE(p.marketing_opt_out, false))
  INTO _notif_enabled, _mkt_enabled
  FROM public.profiles p
  WHERE p.id = p_user_id;

  INSERT INTO public.native_push_devices (
    user_id,
    platform,
    device_id,
    fcm_token,
    app_version,
    notifications_enabled,
    marketing_push_enabled,
    is_active,
    active_session_id,
    registration_seq,
    signed_out_at,
    invalidated_reason,
    last_seen_at,
    updated_at
  )
  VALUES (
    p_user_id,
    p_platform,
    _clean_device,
    _clean_token,
    NULLIF(pg_catalog.btrim(COALESCE(p_app_version, '')), ''),
    COALESCE(_notif_enabled, true),
    COALESCE(_mkt_enabled, false),
    true,
    p_session_id,
    _seq,
    NULL,
    NULL,
    _now,
    _now
  )
  ON CONFLICT (user_id, device_id) DO UPDATE SET
    platform = EXCLUDED.platform,
    fcm_token = EXCLUDED.fcm_token,
    app_version = COALESCE(EXCLUDED.app_version, public.native_push_devices.app_version),
    notifications_enabled = EXCLUDED.notifications_enabled,
    marketing_push_enabled = EXCLUDED.marketing_push_enabled,
    is_active = true,
    active_session_id = p_session_id,
    registration_seq = _seq,
    signed_out_at = NULL,
    invalidated_reason = NULL,
    last_seen_at = _now,
    updated_at = _now
  RETURNING * INTO _row;

  UPDATE public.native_push_session_fences f
  SET last_registered_seq = GREATEST(f.last_registered_seq, _seq),
      updated_at = _now
  WHERE f.session_id = p_session_id
    AND f.device_id = _clean_device;

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'deviceId', _clean_device,
    'sessionId', p_session_id,
    'registrationSeq', _row.registration_seq
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.register_native_push_device_fenced(uuid, uuid, text, text, text, text, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_native_push_device_fenced(uuid, uuid, text, text, text, text, bigint) TO service_role;

-- 4. Atomic deactivation + timeout/sign-out fencing (safe with zero existing device rows)
--    Hardened SET search_path = '' with strict lock order: dev -> native_push_devices -> native_push_session_fences
CREATE OR REPLACE FUNCTION public.deactivate_native_push_device_fenced(
  p_user_id uuid,
  p_device_id text,
  p_session_id uuid,
  p_reason text DEFAULT 'user_sign_out',
  p_attempt_seq bigint DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _now timestamptz := pg_catalog.now();
  _clean_device text := pg_catalog.btrim(COALESCE(p_device_id, ''));
  _clean_reason text := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_reason, '')), ''), 'user_sign_out');
  _is_timeout boolean := (_clean_reason = 'client_timeout');
  _seq bigint := GREATEST(COALESCE(p_attempt_seq, 0), 0);
  _dev public.native_push_devices%ROWTYPE;
  _fence public.native_push_session_fences%ROWTYPE;
  _outcome text := 'fenced';
BEGIN
  IF p_user_id IS NULL OR p_session_id IS NULL OR pg_catalog.length(_clean_device) < 2 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'deactivated', false, 'reason', 'invalid_deactivate_input');
  END IF;

  -- Tier 1 advisory lock: dev (matches register_native_push_device_fenced)
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('native_push_dev:' || _clean_device, 0));

  -- Tier 4: Lock caller's device row if one exists
  SELECT *
  INTO _dev
  FROM public.native_push_devices d
  WHERE d.user_id = p_user_id
    AND d.device_id = _clean_device
  FOR UPDATE;

  -- Tier 5: Record/update per-(session_id, device_id) fence cleanly even with 0 device rows
  INSERT INTO public.native_push_session_fences (session_id, device_id, user_id, updated_at)
  VALUES (p_session_id, _clean_device, p_user_id, _now)
  ON CONFLICT (session_id, device_id) DO NOTHING;

  SELECT *
  INTO _fence
  FROM public.native_push_session_fences f
  WHERE f.session_id = p_session_id
    AND f.device_id = _clean_device
  FOR UPDATE;

  IF _fence.user_id <> p_user_id THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'deactivated', false, 'reason', 'session_user_mismatch');
  END IF;

  IF _is_timeout THEN
    UPDATE public.native_push_session_fences f
    SET fenced_before_seq = GREATEST(f.fenced_before_seq, _seq),
        updated_at = _now
    WHERE f.session_id = p_session_id
      AND f.device_id = _clean_device;
  ELSE
    UPDATE public.native_push_session_fences f
    SET revoked = true,
        revoked_reason = _clean_reason,
        revoked_at = COALESCE(f.revoked_at, _now),
        fenced_before_seq = GREATEST(f.fenced_before_seq, _seq),
        updated_at = _now
    WHERE f.session_id = p_session_id
      AND f.device_id = _clean_device;
  END IF;

  IF _dev.id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'deactivated', false, 'reason', 'fenced_without_device_row');
  END IF;

  IF _dev.is_active = false THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'deactivated', false, 'reason', 'already_inactive');
  END IF;

  -- Protect newer sessions (same user re-login or newer concurrent session)
  IF _dev.active_session_id IS NOT NULL AND _dev.active_session_id IS DISTINCT FROM p_session_id THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'deactivated', false, 'reason', 'stale_session_ignored');
  END IF;

  -- Protect higher-sequence retry registrations inside the same session
  IF _seq > 0 AND _dev.registration_seq > _seq THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'deactivated', false, 'reason', 'superseded_by_newer_registration');
  END IF;

  IF _is_timeout AND _dev.active_session_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', true, 'deactivated', false, 'reason', 'fenced_timeout_no_active_session');
  END IF;

  UPDATE public.native_push_devices d
  SET is_active = false,
      active_session_id = NULL,
      signed_out_at = CASE WHEN _is_timeout THEN d.signed_out_at ELSE _now END,
      invalidated_reason = _clean_reason,
      updated_at = _now
  WHERE d.id = _dev.id;

  _outcome := CASE WHEN _is_timeout THEN 'deactivated_timed_out_registration' ELSE 'deactivated_on_sign_out' END;

  RETURN pg_catalog.jsonb_build_object('ok', true, 'deactivated', true, 'reason', _outcome);
END;
$function$;

REVOKE ALL ON FUNCTION public.deactivate_native_push_device_fenced(uuid, text, uuid, text, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deactivate_native_push_device_fenced(uuid, text, uuid, text, bigint) TO service_role;

-- 5. Session-validated active device lookup for push dispatch:
--    Prunes stale rows tied to revoked/expired auth.sessions or revoked per-device fences
CREATE OR REPLACE FUNCTION public.list_active_native_push_devices_for_users_fenced(
  p_user_ids uuid[]
)
RETURNS SETOF public.native_push_devices
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  _now timestamptz := pg_catalog.now();
BEGIN
  IF p_user_ids IS NULL OR pg_catalog.array_length(p_user_ids, 1) IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.native_push_devices d
  SET is_active = false,
      active_session_id = NULL,
      signed_out_at = COALESCE(d.signed_out_at, _now),
      invalidated_reason = COALESCE(d.invalidated_reason, 'session_revoked_or_expired'),
      updated_at = _now
  WHERE d.user_id = ANY(p_user_ids)
    AND d.is_active = true
    AND (
      d.active_session_id IS NULL
      OR NOT EXISTS (
        SELECT 1
        FROM auth.sessions s
        WHERE s.id = d.active_session_id
          AND s.user_id = d.user_id
          AND (s.not_after IS NULL OR s.not_after > _now)
      )
      OR EXISTS (
        SELECT 1
        FROM public.native_push_session_fences f
        WHERE f.session_id = d.active_session_id
          AND f.device_id = d.device_id
          AND f.revoked = true
      )
    );

  RETURN QUERY
  SELECT d.*
  FROM public.native_push_devices d
  WHERE d.user_id = ANY(p_user_ids)
    AND d.is_active = true
    AND d.active_session_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM auth.sessions s
      WHERE s.id = d.active_session_id
        AND s.user_id = d.user_id
        AND (s.not_after IS NULL OR s.not_after > _now)
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.native_push_session_fences f
      WHERE f.session_id = d.active_session_id
        AND f.device_id = d.device_id
        AND f.revoked = true
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.list_active_native_push_devices_for_users_fenced(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_active_native_push_devices_for_users_fenced(uuid[]) TO service_role;
