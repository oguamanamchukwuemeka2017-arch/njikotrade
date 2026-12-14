-- ADM-8B-2: Protect ai_prompts, user_roles & platform_settings direct writes;
-- harden admin_pins with lockout; add admin_stepup_sessions & immutable admin_audit_logs;
-- move admin PIN/step-up and privileged admin RPCs to service_role-only execution.

-- 1. Protect public.ai_prompts (preserve all existing prompt rows)
ALTER TABLE public.ai_prompts ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'ai_prompts'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  END LOOP;
END $$;

REVOKE ALL ON TABLE public.ai_prompts FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.ai_prompts TO service_role;

CREATE POLICY "ai_prompts server only"
  ON public.ai_prompts
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

-- 2. Protect user_roles & platform_settings direct writes
REVOKE INSERT, UPDATE, DELETE ON TABLE public.user_roles FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.user_roles TO service_role;

DROP POLICY IF EXISTS "platform_settings admin write" ON public.platform_settings;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.platform_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.platform_settings TO anon, authenticated;
GRANT ALL ON TABLE public.platform_settings TO service_role;

-- 3. Harden public.admin_pins (preserving all existing rows/hashes)
ALTER TABLE public.admin_pins
  ADD COLUMN IF NOT EXISTS failed_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_until timestamptz NULL,
  ADD COLUMN IF NOT EXISTS last_failed_at timestamptz NULL;

ALTER TABLE public.admin_pins ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'admin_pins'
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);
  END LOOP;
END $$;

REVOKE ALL ON TABLE public.admin_pins FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_pins TO service_role;

CREATE POLICY "admin_pins server only"
  ON public.admin_pins
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

-- 4. Create public.admin_stepup_sessions
CREATE TABLE IF NOT EXISTS public.admin_stepup_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  auth_session_id text NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NULL,
  use_count integer NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_admin_stepup_user_active
  ON public.admin_stepup_sessions (user_id, expires_at DESC)
  WHERE revoked_at IS NULL;

ALTER TABLE public.admin_stepup_sessions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_stepup_sessions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_stepup_sessions TO service_role;

DROP POLICY IF EXISTS "admin_stepup_sessions server only" ON public.admin_stepup_sessions;
CREATE POLICY "admin_stepup_sessions server only"
  ON public.admin_stepup_sessions
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

-- 5. Create immutable public.admin_audit_logs
CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id uuid NULL,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text NULL,
  outcome text NOT NULL CHECK (outcome IN ('success', 'denied', 'failed')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created_at
  ON public.admin_audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_admin_created_at
  ON public.admin_audit_logs (admin_user_id, created_at DESC);

ALTER TABLE public.admin_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_audit_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.admin_audit_logs TO authenticated;
GRANT SELECT, INSERT ON TABLE public.admin_audit_logs TO service_role;

DROP POLICY IF EXISTS "admin_audit_logs admin read" ON public.admin_audit_logs;
CREATE POLICY "admin_audit_logs admin read"
  ON public.admin_audit_logs
  FOR SELECT
  TO authenticated
  USING (public.has_role(auth.uid(), 'admin'));

CREATE OR REPLACE FUNCTION public._reject_admin_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  RAISE EXCEPTION 'admin_audit_logs_immutable';
END;
$function$;

REVOKE ALL ON FUNCTION public._reject_admin_audit_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_admin_audit_logs_immutable ON public.admin_audit_logs;
CREATE TRIGGER trg_admin_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.admin_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public._reject_admin_audit_mutation();

CREATE OR REPLACE FUNCTION public._sanitize_admin_audit_metadata(_meta jsonb)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'public'
AS $function$
DECLARE
  _kind text;
  _obj jsonb := '{}'::jsonb;
  _arr jsonb := '[]'::jsonb;
  _k text;
  _v jsonb;
  _txt text;
  _elem jsonb;
BEGIN
  IF _meta IS NULL THEN
    RETURN '{}'::jsonb;
  END IF;

  _kind := jsonb_typeof(_meta);

  IF _kind = 'object' THEN
    FOR _k, _v IN SELECT key, value FROM jsonb_each(_meta) LOOP
      IF lower(_k) ~ '(^|[-_])(secret|token|pin|password|api_key|authorization|content|prompt_content|raw_key|pin_hash)($|[-_])'
         OR lower(_k) ~ '(secret|token|password|api_key|prompt_content|raw_key|pin_hash)' THEN
        _obj := _obj || jsonb_build_object(_k, '[REDACTED]'::text);
      ELSE
        _obj := _obj || jsonb_build_object(_k, public._sanitize_admin_audit_metadata(_v));
      END IF;
    END LOOP;
    RETURN _obj;
  ELSIF _kind = 'array' THEN
    FOR _elem IN SELECT value FROM jsonb_array_elements(_meta) LOOP
      _arr := _arr || jsonb_build_array(public._sanitize_admin_audit_metadata(_elem));
    END LOOP;
    RETURN _arr;
  ELSIF _kind = 'string' THEN
    _txt := _meta #>> '{}';
    IF _txt ~ '(AIzaSy|sk_live_|sk_test_|pk_live_|pk_test_|Bearer\s|eyJ)' THEN
      RETURN to_jsonb('[REDACTED]'::text);
    END IF;
    RETURN _meta;
  ELSE
    RETURN _meta;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public._sanitize_admin_audit_metadata(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._sanitize_admin_audit_metadata(jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.record_admin_audit(
  _admin_user_id uuid,
  _action text,
  _resource_type text,
  _resource_id text DEFAULT NULL,
  _outcome text DEFAULT 'success',
  _metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _id uuid;
  _clean_outcome text := COALESCE(_outcome, 'success');
  _sanitized jsonb;
BEGIN
  IF _clean_outcome NOT IN ('success', 'denied', 'failed') THEN
    RAISE EXCEPTION 'invalid_audit_outcome';
  END IF;

  _sanitized := public._sanitize_admin_audit_metadata(COALESCE(_metadata, '{}'::jsonb));

  INSERT INTO public.admin_audit_logs (
    admin_user_id,
    action,
    resource_type,
    resource_id,
    outcome,
    metadata
  )
  VALUES (
    _admin_user_id,
    _action,
    _resource_type,
    _resource_id,
    _clean_outcome,
    _sanitized
  )
  RETURNING id INTO _id;

  RETURN _id;
END;
$function$;

REVOKE ALL ON FUNCTION public.record_admin_audit(uuid, text, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_admin_audit(uuid, text, text, text, text, jsonb) TO service_role;

-- 6. Server-only PIN & step-up RPCs
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pgcrypto') THEN
    CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.has_admin_pin()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _uid uuid := auth.uid();
BEGIN
  IF _uid IS NULL OR NOT public.has_role(_uid, 'admin') THEN
    RETURN false;
  END IF;
  RETURN EXISTS (SELECT 1 FROM public.admin_pins WHERE user_id = _uid);
END;
$function$;

REVOKE ALL ON FUNCTION public.has_admin_pin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_admin_pin() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.has_admin_pin_for_user(_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF _user_id IS NULL OR NOT public.has_role(_user_id, 'admin') THEN
    RETURN false;
  END IF;
  RETURN EXISTS (SELECT 1 FROM public.admin_pins WHERE user_id = _user_id);
END;
$function$;

REVOKE ALL ON FUNCTION public.has_admin_pin_for_user(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.has_admin_pin_for_user(uuid) TO service_role;

DROP FUNCTION IF EXISTS public.set_admin_pin(text);

CREATE OR REPLACE FUNCTION public.verify_admin_pin(_pin text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  RAISE EXCEPTION 'use_server_admin_stepup';
END;
$function$;

REVOKE ALL ON FUNCTION public.verify_admin_pin(text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.issue_admin_stepup_for_user(
  _user_id uuid,
  _pin text,
  _auth_session_id text DEFAULT NULL,
  _ttl_seconds integer DEFAULT 900
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _now timestamptz := now();
  _pin_row public.admin_pins%ROWTYPE;
  _base_attempts integer;
  _next_attempts integer;
  _next_locked_until timestamptz;
  _ttl integer := GREATEST(60, LEAST(COALESCE(_ttl_seconds, 900), 3600));
  _raw_token text;
  _token_hash text;
  _expires_at timestamptz;
  _clean_session_id text := NULLIF(btrim(COALESCE(_auth_session_id, '')), '');
  _uuid_re CONSTANT text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  _stepup_id uuid;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;
  IF NOT public.has_role(_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF _clean_session_id IS NULL OR _clean_session_id !~* _uuid_re THEN
    RETURN jsonb_build_object('ok', false, 'error', 'missing_auth_session');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM auth.sessions s
    WHERE s.id = _clean_session_id::uuid
      AND s.user_id = _user_id
      AND (s.not_after IS NULL OR s.not_after > _now)
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'auth_session_revoked');
  END IF;

  SELECT * INTO _pin_row
  FROM public.admin_pins
  WHERE user_id = _user_id
  FOR UPDATE;

  IF _pin_row.user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'pin_not_set');
  END IF;

  IF _pin_row.locked_until IS NOT NULL AND _pin_row.locked_until > _now THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'pin_locked',
      'failed_attempts', _pin_row.failed_attempts,
      'locked_until', _pin_row.locked_until
    );
  END IF;

  IF _pin IS NULL
     OR _pin !~ '^[0-9]{6}$'
     OR extensions.crypt(_pin, _pin_row.pin_hash) <> _pin_row.pin_hash THEN
    _base_attempts := CASE
      WHEN _pin_row.locked_until IS NOT NULL AND _pin_row.locked_until <= _now THEN 0
      ELSE _pin_row.failed_attempts
    END;
    _next_attempts := _base_attempts + 1;
    _next_locked_until := CASE
      WHEN _next_attempts >= 5 THEN _now + interval '15 minutes'
      ELSE NULL
    END;

    UPDATE public.admin_pins
    SET failed_attempts = _next_attempts,
        locked_until = _next_locked_until,
        last_failed_at = _now
    WHERE user_id = _user_id;

    RETURN jsonb_build_object(
      'ok', false,
      'error', CASE WHEN _next_locked_until IS NOT NULL THEN 'pin_locked' ELSE 'invalid_pin' END,
      'failed_attempts', _next_attempts,
      'locked_until', _next_locked_until
    );
  END IF;

  UPDATE public.admin_pins
  SET failed_attempts = 0,
      locked_until = NULL,
      last_failed_at = NULL
  WHERE user_id = _user_id;

  _raw_token := encode(extensions.gen_random_bytes(32), 'hex');
  _token_hash := encode(pg_catalog.sha256(convert_to(_raw_token, 'UTF8')), 'hex');
  _expires_at := _now + make_interval(secs => _ttl);

  INSERT INTO public.admin_stepup_sessions (
    user_id,
    token_hash,
    auth_session_id,
    expires_at
  )
  VALUES (
    _user_id,
    _token_hash,
    _clean_session_id,
    _expires_at
  )
  RETURNING id INTO _stepup_id;

  RETURN jsonb_build_object(
    'ok', true,
    'token', _raw_token,
    'stepup_id', _stepup_id,
    'expires_at', _expires_at,
    'auth_session_id', _clean_session_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.issue_admin_stepup_for_user(uuid, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_admin_stepup_for_user(uuid, text, text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.verify_admin_stepup_for_user(
  _user_id uuid,
  _token text,
  _auth_session_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _now timestamptz := now();
  _clean_token text := NULLIF(btrim(COALESCE(_token, '')), '');
  _clean_session_id text := NULLIF(btrim(COALESCE(_auth_session_id, '')), '');
  _uuid_re CONSTANT text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  _token_hash text;
  _sess public.admin_stepup_sessions%ROWTYPE;
BEGIN
  IF _user_id IS NULL OR NOT public.has_role(_user_id, 'admin') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden');
  END IF;

  IF _clean_session_id IS NULL OR _clean_session_id !~* _uuid_re THEN
    RETURN jsonb_build_object('ok', false, 'error', 'missing_auth_session');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM auth.sessions s
    WHERE s.id = _clean_session_id::uuid
      AND s.user_id = _user_id
      AND (s.not_after IS NULL OR s.not_after > _now)
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'auth_session_revoked');
  END IF;

  IF _clean_token IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'missing_token');
  END IF;

  _token_hash := encode(pg_catalog.sha256(convert_to(_clean_token, 'UTF8')), 'hex');

  SELECT * INTO _sess
  FROM public.admin_stepup_sessions
  WHERE token_hash = _token_hash
  FOR UPDATE;

  IF _sess.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_token');
  END IF;

  IF _sess.user_id <> _user_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'user_mismatch');
  END IF;

  IF _sess.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'token_revoked');
  END IF;

  IF _sess.expires_at <= _now THEN
    RETURN jsonb_build_object('ok', false, 'error', 'token_expired');
  END IF;

  IF _sess.auth_session_id IS NULL OR _sess.auth_session_id <> _clean_session_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'session_mismatch');
  END IF;

  UPDATE public.admin_stepup_sessions
  SET last_used_at = _now,
      use_count = use_count + 1
  WHERE id = _sess.id;

  RETURN jsonb_build_object(
    'ok', true,
    'stepup_id', _sess.id,
    'expires_at', _sess.expires_at,
    'use_count', _sess.use_count + 1
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.verify_admin_stepup_for_user(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_admin_stepup_for_user(uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.revoke_admin_stepups_for_user(
  _user_id uuid,
  _token text DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _clean_token text := NULLIF(btrim(COALESCE(_token, '')), '');
  _token_hash text;
  _count integer := 0;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;

  IF _clean_token IS NOT NULL THEN
    _token_hash := encode(pg_catalog.sha256(convert_to(_clean_token, 'UTF8')), 'hex');
    UPDATE public.admin_stepup_sessions
    SET revoked_at = now()
    WHERE user_id = _user_id
      AND token_hash = _token_hash
      AND revoked_at IS NULL;
  ELSE
    UPDATE public.admin_stepup_sessions
    SET revoked_at = now()
    WHERE user_id = _user_id
      AND revoked_at IS NULL;
  END IF;

  GET DIAGNOSTICS _count = ROW_COUNT;
  RETURN _count;
END;
$function$;

REVOKE ALL ON FUNCTION public.revoke_admin_stepups_for_user(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_admin_stepups_for_user(uuid, text) TO service_role;

DROP FUNCTION IF EXISTS public.set_admin_pin_for_user(uuid, text, text);
CREATE OR REPLACE FUNCTION public.set_admin_pin_for_user(
  _user_id uuid,
  _new_pin text,
  _current_pin text DEFAULT NULL,
  _auth_session_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  _now timestamptz := now();
  _pin_row public.admin_pins%ROWTYPE;
  _base_attempts integer;
  _next_attempts integer;
  _next_locked_until timestamptz;
  _revoked_count integer := 0;
  _clean_session_id text := NULLIF(btrim(COALESCE(_auth_session_id, '')), '');
  _uuid_re CONSTANT text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION 'not_authenticated';
  END IF;
  IF NOT public.has_role(_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF _clean_session_id IS NULL OR _clean_session_id !~* _uuid_re THEN
    RETURN jsonb_build_object('ok', false, 'error', 'missing_auth_session');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM auth.sessions s
    WHERE s.id = _clean_session_id::uuid
      AND s.user_id = _user_id
      AND (s.not_after IS NULL OR s.not_after > _now)
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'auth_session_revoked');
  END IF;
  IF _new_pin IS NULL OR _new_pin !~ '^[0-9]{6}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_new_pin');
  END IF;

  SELECT * INTO _pin_row
  FROM public.admin_pins
  WHERE user_id = _user_id
  FOR UPDATE;

  IF _pin_row.user_id IS NOT NULL THEN
    IF _pin_row.locked_until IS NOT NULL AND _pin_row.locked_until > _now THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'pin_locked',
        'failed_attempts', _pin_row.failed_attempts,
        'locked_until', _pin_row.locked_until
      );
    END IF;

    IF _current_pin IS NULL
       OR _current_pin !~ '^[0-9]{6}$'
       OR extensions.crypt(_current_pin, _pin_row.pin_hash) <> _pin_row.pin_hash THEN
      _base_attempts := CASE
        WHEN _pin_row.locked_until IS NOT NULL AND _pin_row.locked_until <= _now THEN 0
        ELSE _pin_row.failed_attempts
      END;
      _next_attempts := _base_attempts + 1;
      _next_locked_until := CASE
        WHEN _next_attempts >= 5 THEN _now + interval '15 minutes'
        ELSE NULL
      END;

      UPDATE public.admin_pins
      SET failed_attempts = _next_attempts,
          locked_until = _next_locked_until,
          last_failed_at = _now
      WHERE user_id = _user_id;

      RETURN jsonb_build_object(
        'ok', false,
        'error', CASE WHEN _next_locked_until IS NOT NULL THEN 'pin_locked' ELSE 'invalid_current_pin' END,
        'failed_attempts', _next_attempts,
        'locked_until', _next_locked_until
      );
    END IF;
  END IF;

  INSERT INTO public.admin_pins (
    user_id,
    pin_hash,
    failed_attempts,
    locked_until,
    last_failed_at,
    updated_at
  )
  VALUES (
    _user_id,
    extensions.crypt(_new_pin, extensions.gen_salt('bf', 10)),
    0,
    NULL,
    NULL,
    _now
  )
  ON CONFLICT (user_id) DO UPDATE
    SET pin_hash = EXCLUDED.pin_hash,
        failed_attempts = 0,
        locked_until = NULL,
        last_failed_at = NULL,
        updated_at = _now;

  UPDATE public.admin_stepup_sessions
  SET revoked_at = _now
  WHERE user_id = _user_id
    AND revoked_at IS NULL;

  GET DIAGNOSTICS _revoked_count = ROW_COUNT;

  PERFORM public.record_admin_audit(
    _user_id,
    CASE WHEN _pin_row.user_id IS NOT NULL THEN 'admin.pin.change' ELSE 'admin.pin.set' END,
    'admin_pin',
    _user_id::text,
    'success',
    jsonb_build_object('revoked_sessions', _revoked_count)
  );

  RETURN jsonb_build_object(
    'ok', true,
    'revoked_sessions', _revoked_count
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.set_admin_pin_for_user(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_admin_pin_for_user(uuid, text, text, text) TO service_role;

-- 7. Lock down privileged admin RPCs (service_role only, with _actor_user_id)

-- 7a. adjust_credits
DROP FUNCTION IF EXISTS public.adjust_credits(uuid, integer, text);
CREATE OR REPLACE FUNCTION public.adjust_credits(
  _user_id uuid,
  _delta integer,
  _description text,
  _actor_user_id uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _actor uuid := COALESCE(_actor_user_id, auth.uid());
  _bal integer;
BEGIN
  IF _actor IS NULL OR NOT public.has_role(_actor, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  UPDATE public.profiles
  SET credits = GREATEST(credits + _delta, 0)
  WHERE id = _user_id
  RETURNING credits INTO _bal;

  IF _bal IS NULL THEN
    RAISE EXCEPTION 'user_not_found';
  END IF;

  INSERT INTO public.credit_transactions (user_id, type, amount, description)
  VALUES (_user_id, 'admin_adjust', _delta, COALESCE(_description, 'Admin adjustment'));

  PERFORM public.record_admin_audit(
    _actor,
    'user.credits.adjust',
    'profiles',
    _user_id::text,
    'success',
    jsonb_build_object('delta', _delta, 'new_balance', _bal)
  );

  RETURN _bal;
END;
$function$;

REVOKE ALL ON FUNCTION public.adjust_credits(uuid, integer, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.adjust_credits(uuid, integer, text, uuid) TO service_role;

-- 7b. admin_reset_free_scans
DROP FUNCTION IF EXISTS public.admin_reset_free_scans(uuid, integer);
CREATE OR REPLACE FUNCTION public.admin_reset_free_scans(
  _user_id uuid,
  _count integer DEFAULT 3,
  _actor_user_id uuid DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _actor uuid := COALESCE(_actor_user_id, auth.uid());
  _rem integer;
BEGIN
  IF _actor IS NULL OR NOT public.has_role(_actor, 'admin') THEN
    RAISE EXCEPTION 'not_authorized';
  END IF;
  IF _count IS NULL OR _count < 0 OR _count > 100 THEN
    RAISE EXCEPTION 'invalid_count';
  END IF;

  UPDATE public.profiles
  SET free_scans_remaining = _count,
      free_scans_expires_at = NULL,
      onboarding_free_scans_granted = _count,
      onboarding_free_scans_used = 0,
      onboarding_ad_scans_used = 0,
      onboarding_ad_scans_allowed = GREATEST(onboarding_ad_scans_allowed, _count)
  WHERE id = _user_id
  RETURNING free_scans_remaining INTO _rem;

  IF _rem IS NULL THEN
    RAISE EXCEPTION 'user_not_found';
  END IF;

  PERFORM public.record_admin_audit(
    _actor,
    'user.free_scans.reset',
    'profiles',
    _user_id::text,
    'success',
    jsonb_build_object('count', _count, 'remaining', _rem)
  );

  RETURN _rem;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_reset_free_scans(uuid, integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reset_free_scans(uuid, integer, uuid) TO service_role;

-- 7c. grant_admin_role
DROP FUNCTION IF EXISTS public.grant_admin_role(uuid);
CREATE OR REPLACE FUNCTION public.grant_admin_role(
  _user_id uuid,
  _actor_user_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _actor uuid := COALESCE(_actor_user_id, auth.uid());
BEGIN
  IF _actor IS NULL OR NOT public.has_role(_actor, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  INSERT INTO public.user_roles (user_id, role)
  VALUES (_user_id, 'admin')
  ON CONFLICT (user_id, role) DO NOTHING;

  PERFORM public.record_admin_audit(
    _actor,
    'user.admin_role.grant',
    'user_roles',
    _user_id::text,
    'success',
    jsonb_build_object('role', 'admin')
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.grant_admin_role(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_admin_role(uuid, uuid) TO service_role;

-- 7d. set_trade_status (preserving all 0020 columns)
DROP FUNCTION IF EXISTS public.set_trade_status(uuid, text);
CREATE OR REPLACE FUNCTION public.set_trade_status(
  _trade_id uuid,
  _status text,
  _actor_user_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _actor uuid := COALESCE(_actor_user_id, auth.uid());
  _owner uuid;
  _is_final boolean := _status IN ('WIN', 'LOSS', 'BE', 'VOID');
  _now timestamptz := now();
BEGIN
  IF _actor IS NULL OR NOT public.has_role(_actor, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF _status NOT IN ('PENDING', 'WIN', 'LOSS', 'BE', 'VOID', 'OPEN') THEN
    RAISE EXCEPTION 'invalid_status';
  END IF;

  UPDATE public.trades
  SET status = _status,
      execution_state = CASE
        WHEN _status IN ('OPEN', 'PENDING') THEN 'OPEN'
        WHEN _status IN ('WIN', 'LOSS', 'BE') THEN 'IN_TRADE'
        ELSE execution_state
      END,
      execution_updated_at = _now,
      user_outcome = CASE WHEN _is_final THEN _status ELSE NULL END,
      outcome_target = CASE WHEN _status = 'WIN' THEN outcome_target ELSE NULL END,
      outcome_platform = CASE WHEN _is_final THEN outcome_platform ELSE NULL END,
      outcome_provenance = CASE WHEN _is_final THEN 'admin_reviewed' ELSE NULL END,
      outcome_reported_at = CASE WHEN _is_final THEN _now ELSE NULL END,
      outcome_reported_by = CASE WHEN _is_final THEN _actor ELSE NULL END,
      settled_at = CASE WHEN _is_final THEN COALESCE(settled_at, _now) ELSE NULL END,
      closed_at = CASE WHEN _is_final THEN COALESCE(closed_at, _now) ELSE NULL END,
      settlement_verified = CASE WHEN _is_final THEN true ELSE false END,
      verification_method = CASE WHEN _is_final THEN 'admin_review' ELSE NULL END,
      settlement_note = CASE
        WHEN _is_final THEN COALESCE(settlement_note, 'Verified by admin review')
        ELSE settlement_note
      END,
      unresolved = false
  WHERE id = _trade_id
  RETURNING user_id INTO _owner;

  IF _owner IS NOT NULL THEN
    PERFORM public.recompute_creator_stats(_owner);
  END IF;

  PERFORM public.record_admin_audit(
    _actor,
    'trade.status.override',
    'trades',
    _trade_id::text,
    'success',
    jsonb_build_object('status', _status, 'owner_id', _owner)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.set_trade_status(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_trade_status(uuid, text, uuid) TO service_role;

-- 7e. admin_resolve_payout
DROP FUNCTION IF EXISTS public.admin_resolve_payout(uuid, text, text);
CREATE OR REPLACE FUNCTION public.admin_resolve_payout(
  _payout_id uuid,
  _status text,
  _note text DEFAULT NULL,
  _actor_user_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _actor uuid := COALESCE(_actor_user_id, auth.uid());
  _row public.creator_payouts;
BEGIN
  IF _actor IS NULL OR NOT public.has_role(_actor, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF _status NOT IN ('paid', 'rejected') THEN
    RAISE EXCEPTION 'invalid_status';
  END IF;

  SELECT * INTO _row FROM public.creator_payouts WHERE id = _payout_id FOR UPDATE;
  IF _row.id IS NULL THEN
    RAISE EXCEPTION 'payout_not_found';
  END IF;
  IF _row.status <> 'pending' THEN
    RAISE EXCEPTION 'already_resolved';
  END IF;

  UPDATE public.creator_payouts
  SET status = _status,
      admin_note = _note,
      paid_at = CASE WHEN _status = 'paid' THEN now() ELSE NULL END
  WHERE id = _payout_id;

  IF _status = 'rejected' THEN
    UPDATE public.profiles
    SET cash_ngn = cash_ngn + _row.amount_ngn
    WHERE id = _row.user_id;
  END IF;

  PERFORM public.record_admin_audit(
    _actor,
    'payout.resolve',
    'creator_payouts',
    _payout_id::text,
    'success',
    jsonb_build_object('status', _status, 'amount_ngn', _row.amount_ngn, 'creator_id', _row.user_id)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_resolve_payout(uuid, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_resolve_payout(uuid, text, text, uuid) TO service_role;

-- 7f. admin_set_creator_flags
DROP FUNCTION IF EXISTS public.admin_set_creator_flags(uuid, boolean, boolean);
CREATE OR REPLACE FUNCTION public.admin_set_creator_flags(
  _user_id uuid,
  _creator_access boolean DEFAULT NULL,
  _payout_approved boolean DEFAULT NULL,
  _actor_user_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _actor uuid := COALESCE(_actor_user_id, auth.uid());
BEGIN
  IF _actor IS NULL OR NOT public.has_role(_actor, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  UPDATE public.profiles
  SET creator_access_granted = COALESCE(_creator_access, creator_access_granted),
      payout_approved = COALESCE(_payout_approved, payout_approved)
  WHERE id = _user_id;

  PERFORM public.record_admin_audit(
    _actor,
    'user.creator_flags.update',
    'profiles',
    _user_id::text,
    'success',
    jsonb_build_object('creator_access', _creator_access, 'payout_approved', _payout_approved)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_set_creator_flags(uuid, boolean, boolean, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_creator_flags(uuid, boolean, boolean, uuid) TO service_role;

-- 7g. admin_list_users
DROP FUNCTION IF EXISTS public.admin_list_users(text, integer);
CREATE OR REPLACE FUNCTION public.admin_list_users(
  _search text DEFAULT NULL,
  _limit integer DEFAULT 50,
  _actor_user_id uuid DEFAULT NULL
)
RETURNS TABLE(
  id uuid,
  handle text,
  display_name text,
  avatar_url text,
  credits integer,
  signup_bonus_claimed boolean,
  referral_count integer,
  referral_credits_earned integer,
  creator_access_granted boolean,
  payout_approved boolean,
  purchased_credits integer,
  cash_ngn integer,
  creator_earnings_ngn integer,
  unresolved_trades integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _actor uuid := COALESCE(_actor_user_id, auth.uid());
BEGIN
  IF _actor IS NULL OR NOT public.has_role(_actor, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  RETURN QUERY
    SELECT p.id, p.handle, p.display_name, p.avatar_url, p.credits, p.signup_bonus_claimed,
           p.referral_count, p.referral_credits_earned,
           p.creator_access_granted, p.payout_approved, p.purchased_credits,
           p.cash_ngn, p.creator_earnings_ngn, p.unresolved_trades
    FROM public.profiles p
    WHERE _search IS NULL OR _search = '' OR p.handle ILIKE '%' || _search || '%'
    ORDER BY p.created_at DESC
    LIMIT _limit;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_list_users(text, integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_users(text, integer, uuid) TO service_role;

-- 7h. admin_list_payouts
DROP FUNCTION IF EXISTS public.admin_list_payouts(text);
CREATE OR REPLACE FUNCTION public.admin_list_payouts(
  _status text DEFAULT NULL,
  _actor_user_id uuid DEFAULT NULL
)
RETURNS TABLE(
  id uuid,
  user_id uuid,
  handle text,
  display_name text,
  amount_ngn integer,
  payout_details text,
  status text,
  admin_note text,
  requested_at timestamptz,
  paid_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _actor uuid := COALESCE(_actor_user_id, auth.uid());
BEGIN
  IF _actor IS NULL OR NOT public.has_role(_actor, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  RETURN QUERY
    SELECT cp.id, cp.user_id, p.handle, p.display_name, cp.amount_ngn, cp.payout_details,
           cp.status, cp.admin_note, cp.requested_at, cp.paid_at
    FROM public.creator_payouts cp
    JOIN public.profiles p ON p.id = cp.user_id
    WHERE _status IS NULL OR _status = '' OR cp.status = _status
    ORDER BY cp.requested_at DESC
    LIMIT 100;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_list_payouts(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_payouts(text, uuid) TO service_role;

-- 7i. admin_list_unresolved_trades
DROP FUNCTION IF EXISTS public.admin_list_unresolved_trades();
CREATE OR REPLACE FUNCTION public.admin_list_unresolved_trades(
  _actor_user_id uuid DEFAULT NULL
)
RETURNS TABLE(
  id uuid,
  user_id uuid,
  handle text,
  pair text,
  timeframe text,
  trade_type text,
  created_at timestamptz,
  resolution_deadline_at timestamptz,
  unresolved_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _actor uuid := COALESCE(_actor_user_id, auth.uid());
BEGIN
  IF _actor IS NULL OR NOT public.has_role(_actor, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  RETURN QUERY
    SELECT t.id, t.user_id, p.handle, t.pair, t.timeframe, t.trade_type, t.created_at,
           t.resolution_deadline_at, t.unresolved_at
    FROM public.trades t
    JOIN public.profiles p ON p.id = t.user_id
    WHERE t.unresolved AND t.settled_at IS NULL
    ORDER BY t.unresolved_at DESC NULLS LAST
    LIMIT 100;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_list_unresolved_trades(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_unresolved_trades(uuid) TO service_role;

-- 7j. Keep admin_delete_trades_before_today() & lock down flag_unresolved_trades()
REVOKE ALL ON FUNCTION public.admin_delete_trades_before_today() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_trades_before_today() TO service_role;

REVOKE ALL ON FUNCTION public.flag_unresolved_trades() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.flag_unresolved_trades() TO service_role;

-- =============================================================================
-- 8. Close remaining direct client writes on admin configuration tables
--    (while preserving customer SELECT reads on public/singleton config tables)
-- =============================================================================

ALTER TABLE public.scan_field_map ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins can insert scan field map" ON public.scan_field_map;
DROP POLICY IF EXISTS "Admins can read scan field map" ON public.scan_field_map;
DROP POLICY IF EXISTS "Admins can update scan field map" ON public.scan_field_map;
REVOKE ALL ON TABLE public.scan_field_map FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.scan_field_map TO service_role;
DROP POLICY IF EXISTS "scan_field_map server only" ON public.scan_field_map;
CREATE POLICY "scan_field_map server only"
  ON public.scan_field_map
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

ALTER TABLE public.monetization_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "admins manage monetization settings" ON public.monetization_settings;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.monetization_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.monetization_settings TO anon, authenticated;
GRANT ALL ON TABLE public.monetization_settings TO service_role;

ALTER TABLE public.ad_networks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "admins manage ad networks" ON public.ad_networks;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.ad_networks FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.ad_networks TO anon, authenticated;
GRANT ALL ON TABLE public.ad_networks TO service_role;

ALTER TABLE public.social_links ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins manage social links" ON public.social_links;
DROP POLICY IF EXISTS "Admins update social links" ON public.social_links;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.social_links FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.social_links TO anon, authenticated;
GRANT ALL ON TABLE public.social_links TO service_role;

ALTER TABLE public.tutorial_links ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Admins insert tutorial links" ON public.tutorial_links;
DROP POLICY IF EXISTS "Admins update tutorial links" ON public.tutorial_links;
DROP POLICY IF EXISTS "Admins delete tutorial links" ON public.tutorial_links;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.tutorial_links FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.tutorial_links TO anon, authenticated;
GRANT ALL ON TABLE public.tutorial_links TO service_role;

-- =============================================================================
-- 9. Atomic in-transaction mutation + audit RPCs (service_role only)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.admin_save_ai_prompt_version(
  _actor_user_id uuid,
  _id uuid DEFAULT NULL,
  _version_label text DEFAULT NULL,
  _content text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _label text := NULLIF(btrim(COALESCE(_version_label, '')), '');
  _row public.ai_prompts%ROWTYPE;
BEGIN
  IF _actor_user_id IS NULL OR NOT public.has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF _label IS NULL THEN RAISE EXCEPTION 'version_label_required'; END IF;
  IF _content IS NULL OR btrim(_content) = '' THEN RAISE EXCEPTION 'prompt_content_required'; END IF;

  IF _id IS NOT NULL THEN
    UPDATE public.ai_prompts
    SET version_label = _label,
        content = _content,
        char_count = length(_content),
        updated_at = now()
    WHERE id = _id
    RETURNING * INTO _row;
    IF _row.id IS NULL THEN RAISE EXCEPTION 'prompt_not_found'; END IF;

    PERFORM public.record_admin_audit(
      _actor_user_id,
      'ai_prompt.update',
      'ai_prompts',
      _row.id::text,
      'success',
      jsonb_build_object('version_label', _row.version_label, 'char_count', _row.char_count)
    );
  ELSE
    INSERT INTO public.ai_prompts (version_label, content, char_count, active)
    VALUES (_label, _content, length(_content), false)
    RETURNING * INTO _row;

    PERFORM public.record_admin_audit(
      _actor_user_id,
      'ai_prompt.create',
      'ai_prompts',
      _row.id::text,
      'success',
      jsonb_build_object('version_label', _row.version_label, 'char_count', _row.char_count)
    );
  END IF;

  RETURN jsonb_build_object(
    'id', _row.id,
    'version_label', _row.version_label,
    'char_count', _row.char_count,
    'active', _row.active,
    'updated_at', _row.updated_at,
    'created_at', _row.created_at,
    'kind', _row.kind
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_save_ai_prompt_version(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_save_ai_prompt_version(uuid, uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_activate_ai_prompt_version(
  _actor_user_id uuid,
  _id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _label text;
BEGIN
  IF _actor_user_id IS NULL OR NOT public.has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT version_label INTO _label FROM public.ai_prompts WHERE id = _id FOR UPDATE;
  IF _label IS NULL THEN RAISE EXCEPTION 'prompt_not_found'; END IF;

  UPDATE public.ai_prompts
  SET active = (id = _id),
      updated_at = CASE WHEN id = _id THEN now() ELSE updated_at END;

  PERFORM public.record_admin_audit(
    _actor_user_id,
    'ai_prompt.activate',
    'ai_prompts',
    _id::text,
    'success',
    jsonb_build_object('version_label', _label)
  );

  RETURN jsonb_build_object('id', _id, 'activated', true);
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_activate_ai_prompt_version(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_activate_ai_prompt_version(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_upsert_gemini_key(
  _actor_user_id uuid,
  _api_key text DEFAULT NULL,
  _remove boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _clean_key text := CASE WHEN COALESCE(_remove, false) THEN NULL ELSE NULLIF(btrim(COALESCE(_api_key, '')), '') END;
BEGIN
  IF _actor_user_id IS NULL OR NOT public.has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF NOT COALESCE(_remove, false) AND (_clean_key IS NULL OR _clean_key !~ '^AIzaSy' OR length(_clean_key) < 10) THEN
    RAISE EXCEPTION 'invalid_gemini_key';
  END IF;

  INSERT INTO public.ai_provider_config (provider, api_key, updated_at)
  VALUES ('gemini', _clean_key, now())
  ON CONFLICT (provider) DO UPDATE
    SET api_key = EXCLUDED.api_key,
        updated_at = EXCLUDED.updated_at;

  PERFORM public.record_admin_audit(
    _actor_user_id,
    CASE WHEN COALESCE(_remove, false) THEN 'ai_config.gemini.remove' ELSE 'ai_config.gemini.save' END,
    'ai_provider_config',
    'gemini',
    'success',
    jsonb_build_object('remove', COALESCE(_remove, false))
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_upsert_gemini_key(uuid, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upsert_gemini_key(uuid, text, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_upsert_payment_provider_config(
  _actor_user_id uuid,
  _provider text,
  _patch jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _updated_fields text[] := ARRAY[]::text[];
  _k text;
BEGIN
  IF _actor_user_id IS NULL OR NOT public.has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF _provider NOT IN ('korapay', 'paystack', 'blockbee', 'crypto') THEN
    RAISE EXCEPTION 'invalid_provider';
  END IF;

  INSERT INTO public.payment_provider_config (provider, updated_at)
  VALUES (_provider, now())
  ON CONFLICT (provider) DO NOTHING;

  UPDATE public.payment_provider_config
  SET live = CASE WHEN _patch ? 'live' THEN (_patch->>'live')::boolean ELSE live END,
      public_key = CASE WHEN _patch ? 'public_key' THEN NULLIF(btrim(COALESCE(_patch->>'public_key', '')), '') ELSE public_key END,
      public_key_test = CASE WHEN _patch ? 'public_key_test' THEN NULLIF(btrim(COALESCE(_patch->>'public_key_test', '')), '') ELSE public_key_test END,
      public_key_live = CASE WHEN _patch ? 'public_key_live' THEN NULLIF(btrim(COALESCE(_patch->>'public_key_live', '')), '') ELSE public_key_live END,
      webhook_url = CASE WHEN _patch ? 'webhook_url' THEN NULLIF(btrim(COALESCE(_patch->>'webhook_url', '')), '') ELSE webhook_url END,
      secret_key_test = CASE WHEN _patch ? 'secret_key_test' THEN NULLIF(btrim(COALESCE(_patch->>'secret_key_test', '')), '') ELSE secret_key_test END,
      secret_key_live = CASE WHEN _patch ? 'secret_key_live' THEN NULLIF(btrim(COALESCE(_patch->>'secret_key_live', '')), '') ELSE secret_key_live END,
      updated_at = now()
  WHERE provider = _provider;

  FOR _k IN SELECT key FROM jsonb_each(COALESCE(_patch, '{}'::jsonb)) LOOP
    IF _k IN ('live', 'public_key', 'public_key_test', 'public_key_live', 'webhook_url', 'secret_key_test', 'secret_key_live') THEN
      _updated_fields := array_append(_updated_fields, _k);
    END IF;
  END LOOP;

  PERFORM public.record_admin_audit(
    _actor_user_id,
    'payment_provider.save',
    'payment_provider_config',
    _provider,
    'success',
    jsonb_build_object('provider', _provider, 'updated_fields', to_jsonb(_updated_fields))
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_upsert_payment_provider_config(uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upsert_payment_provider_config(uuid, text, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_update_platform_settings(
  _actor_user_id uuid,
  _patch jsonb,
  _action text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF _actor_user_id IS NULL OR NOT public.has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  UPDATE public.platform_settings
  SET usd_enabled = CASE WHEN _patch ? 'usd_enabled' THEN (_patch->>'usd_enabled')::boolean ELSE usd_enabled END,
      usdt_enabled = CASE WHEN _patch ? 'usdt_enabled' THEN (_patch->>'usdt_enabled')::boolean ELSE usdt_enabled END,
      creator_revenue_share_pct = CASE WHEN _patch ? 'creator_revenue_share_pct' THEN (_patch->>'creator_revenue_share_pct')::integer ELSE creator_revenue_share_pct END,
      whatsapp_url = CASE WHEN _patch ? 'whatsapp_url' THEN NULLIF(btrim(COALESCE(_patch->>'whatsapp_url', '')), '') ELSE whatsapp_url END,
      telegram_url = CASE WHEN _patch ? 'telegram_url' THEN NULLIF(btrim(COALESCE(_patch->>'telegram_url', '')), '') ELSE telegram_url END,
      youtube_url = CASE WHEN _patch ? 'youtube_url' THEN NULLIF(btrim(COALESCE(_patch->>'youtube_url', '')), '') ELSE youtube_url END,
      instagram_url = CASE WHEN _patch ? 'instagram_url' THEN NULLIF(btrim(COALESCE(_patch->>'instagram_url', '')), '') ELSE instagram_url END,
      tiktok_url = CASE WHEN _patch ? 'tiktok_url' THEN NULLIF(btrim(COALESCE(_patch->>'tiktok_url', '')), '') ELSE tiktok_url END,
      x_url = CASE WHEN _patch ? 'x_url' THEN NULLIF(btrim(COALESCE(_patch->>'x_url', '')), '') ELSE x_url END,
      support_whatsapp_url = CASE WHEN _patch ? 'support_whatsapp_url' THEN NULLIF(btrim(COALESCE(_patch->>'support_whatsapp_url', '')), '') ELSE support_whatsapp_url END,
      support_telegram_url = CASE WHEN _patch ? 'support_telegram_url' THEN NULLIF(btrim(COALESCE(_patch->>'support_telegram_url', '')), '') ELSE support_telegram_url END,
      updated_at = now()
  WHERE id = true;

  PERFORM public.record_admin_audit(
    _actor_user_id,
    COALESCE(NULLIF(btrim(_action), ''), 'platform_settings.update'),
    'platform_settings',
    'true',
    'success',
    COALESCE(_patch, '{}'::jsonb)
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_update_platform_settings(uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_platform_settings(uuid, jsonb, text) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_flag_unresolved_trades(_actor_user_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _flagged integer := 0;
BEGIN
  IF _actor_user_id IS NULL OR NOT public.has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT public.flag_unresolved_trades() INTO _flagged;
  _flagged := COALESCE(_flagged, 0);

  PERFORM public.record_admin_audit(
    _actor_user_id,
    'trades.flag_unresolved',
    'trades',
    NULL,
    'success',
    jsonb_build_object('flagged_count', _flagged)
  );

  RETURN _flagged;
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_flag_unresolved_trades(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_flag_unresolved_trades(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_save_scan_field_map(
  _actor_user_id uuid,
  _mapping jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _clean jsonb := COALESCE(_mapping, '{}'::jsonb);
BEGIN
  IF _actor_user_id IS NULL OR NOT public.has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  INSERT INTO public.scan_field_map (id, mapping, updated_at)
  VALUES ('default', _clean, now())
  ON CONFLICT (id) DO UPDATE
    SET mapping = EXCLUDED.mapping,
        updated_at = EXCLUDED.updated_at;

  PERFORM public.record_admin_audit(
    _actor_user_id,
    'scan_field_map.update',
    'scan_field_map',
    'default',
    'success',
    jsonb_build_object('field_count', (SELECT count(*) FROM jsonb_object_keys(_clean)))
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_save_scan_field_map(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_save_scan_field_map(uuid, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_update_monetization_settings(
  _actor_user_id uuid,
  _patch jsonb,
  _action text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF _actor_user_id IS NULL OR NOT public.has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  UPDATE public.monetization_settings
  SET gate_enabled = CASE WHEN _patch ? 'gate_enabled' THEN (_patch->>'gate_enabled')::boolean ELSE gate_enabled END,
      daily_free_scans = CASE WHEN _patch ? 'daily_free_scans' THEN GREATEST(0, (_patch->>'daily_free_scans')::integer) ELSE daily_free_scans END,
      daily_ad_unlocks = CASE WHEN _patch ? 'daily_ad_unlocks' THEN GREATEST(0, (_patch->>'daily_ad_unlocks')::integer) ELSE daily_ad_unlocks END,
      min_stop_xauusd = CASE WHEN _patch ? 'min_stop_xauusd' THEN GREATEST(0, (_patch->>'min_stop_xauusd')::numeric) ELSE min_stop_xauusd END,
      min_stop_btcusd = CASE WHEN _patch ? 'min_stop_btcusd' THEN GREATEST(0, (_patch->>'min_stop_btcusd')::numeric) ELSE min_stop_btcusd END,
      updated_at = now()
  WHERE id = true;

  PERFORM public.record_admin_audit(
    _actor_user_id,
    COALESCE(NULLIF(btrim(_action), ''), 'monetization_settings.update'),
    'monetization_settings',
    'true',
    'success',
    COALESCE(_patch, '{}'::jsonb)
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_update_monetization_settings(uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_monetization_settings(uuid, jsonb, text) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_save_ad_network(
  _actor_user_id uuid,
  _network text,
  _enabled boolean,
  _credentials jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF _actor_user_id IS NULL OR NOT public.has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  INSERT INTO public.ad_networks (network, enabled, credentials, updated_at)
  VALUES (_network, COALESCE(_enabled, false), COALESCE(_credentials, '{}'::jsonb), now())
  ON CONFLICT (network) DO UPDATE
    SET enabled = EXCLUDED.enabled,
        credentials = EXCLUDED.credentials,
        updated_at = EXCLUDED.updated_at;

  PERFORM public.record_admin_audit(
    _actor_user_id,
    'ad_network.update',
    'ad_networks',
    _network,
    'success',
    jsonb_build_object('network', _network, 'enabled', COALESCE(_enabled, false))
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_save_ad_network(uuid, text, boolean, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_save_ad_network(uuid, text, boolean, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_save_social_link(
  _actor_user_id uuid,
  _platform text,
  _url text,
  _channel_id text DEFAULT NULL,
  _include_channel boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _clean_url text := NULLIF(btrim(COALESCE(_url, '')), '');
  _clean_channel text := NULLIF(btrim(COALESCE(_channel_id, '')), '');
BEGIN
  IF _actor_user_id IS NULL OR NOT public.has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  INSERT INTO public.social_links (platform, url, channel_id, updated_at)
  VALUES (_platform, _clean_url, CASE WHEN _include_channel THEN _clean_channel ELSE NULL END, now())
  ON CONFLICT (platform) DO UPDATE
    SET url = EXCLUDED.url,
        channel_id = CASE WHEN _include_channel THEN _clean_channel ELSE public.social_links.channel_id END,
        updated_at = EXCLUDED.updated_at;

  PERFORM public.record_admin_audit(
    _actor_user_id,
    'social_link.update',
    'social_links',
    _platform,
    'success',
    jsonb_build_object('platform', _platform, 'has_url', _clean_url IS NOT NULL)
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_save_social_link(uuid, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_save_social_link(uuid, text, text, text, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_save_tutorial_link(
  _actor_user_id uuid,
  _id uuid DEFAULT NULL,
  _title text DEFAULT NULL,
  _url text DEFAULT NULL,
  _description text DEFAULT NULL,
  _topic text DEFAULT NULL,
  _duration text DEFAULT NULL,
  _sort_order integer DEFAULT 0
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _out_id uuid;
BEGIN
  IF _actor_user_id IS NULL OR NOT public.has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF _id IS NOT NULL THEN
    UPDATE public.tutorial_links
    SET title = btrim(COALESCE(_title, '')),
        url = btrim(COALESCE(_url, '')),
        description = NULLIF(btrim(COALESCE(_description, '')), ''),
        topic = COALESCE(NULLIF(btrim(COALESCE(_topic, '')), ''), 'General'),
        duration = NULLIF(btrim(COALESCE(_duration, '')), ''),
        sort_order = COALESCE(_sort_order, 0)
    WHERE id = _id
    RETURNING id INTO _out_id;
    IF _out_id IS NULL THEN RAISE EXCEPTION 'tutorial_not_found'; END IF;
  ELSE
    INSERT INTO public.tutorial_links (title, url, description, topic, duration, sort_order)
    VALUES (
      btrim(COALESCE(_title, '')),
      btrim(COALESCE(_url, '')),
      NULLIF(btrim(COALESCE(_description, '')), ''),
      COALESCE(NULLIF(btrim(COALESCE(_topic, '')), ''), 'General'),
      NULLIF(btrim(COALESCE(_duration, '')), ''),
      COALESCE(_sort_order, 0)
    )
    RETURNING id INTO _out_id;
  END IF;

  PERFORM public.record_admin_audit(
    _actor_user_id,
    CASE WHEN _id IS NOT NULL THEN 'tutorial_link.update' ELSE 'tutorial_link.create' END,
    'tutorial_links',
    _out_id::text,
    'success',
    jsonb_build_object('topic', COALESCE(NULLIF(btrim(COALESCE(_topic, '')), ''), 'General'))
  );

  RETURN _out_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_save_tutorial_link(uuid, uuid, text, text, text, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_save_tutorial_link(uuid, uuid, text, text, text, text, text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_delete_tutorial_link(
  _actor_user_id uuid,
  _id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF _actor_user_id IS NULL OR NOT public.has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  DELETE FROM public.tutorial_links WHERE id = _id;

  PERFORM public.record_admin_audit(
    _actor_user_id,
    'tutorial_link.delete',
    'tutorial_links',
    _id::text,
    'success',
    '{}'::jsonb
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_delete_tutorial_link(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_tutorial_link(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_reorder_tutorial_link(
  _actor_user_id uuid,
  _id uuid,
  _sort_order integer
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF _actor_user_id IS NULL OR NOT public.has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  UPDATE public.tutorial_links SET sort_order = _sort_order WHERE id = _id;

  PERFORM public.record_admin_audit(
    _actor_user_id,
    'tutorial_link.reorder',
    'tutorial_links',
    _id::text,
    'success',
    jsonb_build_object('sort_order', _sort_order)
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_reorder_tutorial_link(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reorder_tutorial_link(uuid, uuid, integer) TO service_role;
