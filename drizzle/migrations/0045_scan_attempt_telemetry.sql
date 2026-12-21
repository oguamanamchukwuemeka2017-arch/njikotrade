-- INT-04B-6: Privacy-safe scan execution telemetry and explicit 180s scan lease alignment.
-- Candidate migration only: NOT applied to production without separate owner approval.

CREATE TABLE IF NOT EXISTS public.scan_job_telemetry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scan_job_id uuid REFERENCES public.scan_jobs(id) ON DELETE SET NULL,
  actor_cohort text NOT NULL DEFAULT 'customer'
    CHECK (actor_cohort IN ('customer', 'admin_or_owner')),
  final_status text NOT NULL CHECK (final_status IN ('done', 'error')),
  error_code text,
  responding_model text,
  fallback_used boolean NOT NULL DEFAULT false,
  overload_detected boolean NOT NULL DEFAULT false,
  total_duration_ms integer,
  attempts jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS scan_job_telemetry_created_at_idx
  ON public.scan_job_telemetry (created_at DESC);

CREATE INDEX IF NOT EXISTS scan_job_telemetry_cohort_created_at_idx
  ON public.scan_job_telemetry (actor_cohort, created_at DESC);

CREATE INDEX IF NOT EXISTS scan_job_telemetry_job_idx
  ON public.scan_job_telemetry (scan_job_id);

ALTER TABLE public.scan_job_telemetry ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.scan_job_telemetry FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.scan_job_telemetry TO service_role;

CREATE OR REPLACE FUNCTION public.claim_scan_job(_job_id uuid, _max_running integer DEFAULT 150)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
  _running integer;
  _status text;
  _stale record;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('scan_job_slots'));

  SELECT status INTO _status FROM public.scan_jobs WHERE id = _job_id AND user_id = _uid FOR UPDATE;
  IF _status IS NULL THEN RAISE EXCEPTION 'job_not_found'; END IF;
  IF _status <> 'queued' THEN RETURN false; END IF;

  -- Stale running jobs (>3 minutes / expired lease) either recover an already-saved trade or
  -- transition atomically to timeout + source-matched credit refund.
  FOR _stale IN
    SELECT id, user_id
    FROM public.scan_jobs
    WHERE status = 'running'
      AND COALESCE(lease_expires_at, started_at + interval '3 minutes') < now()
    ORDER BY started_at ASC
    LIMIT 25
  LOOP
    PERFORM public.refund_failed_scan_job(
      _stale.id,
      _stale.user_id,
      'Job timed out before completion',
      NULL,
      'timeout',
      true
    );
  END LOOP;

  SELECT count(*) INTO _running FROM public.scan_jobs WHERE status = 'running';
  IF _running >= GREATEST(_max_running, 1) THEN RETURN false; END IF;

  UPDATE public.scan_jobs
    SET status = 'running',
        started_at = now(),
        last_heartbeat_at = now(),
        lease_expires_at = now() + interval '3 minutes',
        attempts = attempts + 1,
        execution_token = gen_random_uuid()
    WHERE id = _job_id;
  RETURN true;
END;
$$;
