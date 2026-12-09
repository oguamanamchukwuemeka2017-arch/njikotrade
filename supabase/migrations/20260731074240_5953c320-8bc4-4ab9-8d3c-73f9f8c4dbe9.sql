CREATE TABLE public.scan_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  input jsonb NOT NULL,
  result jsonb,
  trade_id uuid,
  error_code text,
  attempts integer NOT NULL DEFAULT 0,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON public.scan_jobs TO authenticated;
GRANT ALL ON public.scan_jobs TO service_role;

ALTER TABLE public.scan_jobs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "scan jobs select own" ON public.scan_jobs
  FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE POLICY "scan jobs insert own" ON public.scan_jobs
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());
CREATE POLICY "scan jobs update own" ON public.scan_jobs
  FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

CREATE INDEX idx_scan_jobs_user_created ON public.scan_jobs (user_id, created_at DESC);
CREATE INDEX idx_scan_jobs_status ON public.scan_jobs (status, created_at) WHERE status IN ('queued','running');

CREATE TRIGGER scan_jobs_set_updated_at
  BEFORE UPDATE ON public.scan_jobs
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Claims a global grading slot for one job. Returns true when the job moved to
-- 'running'; false when the concurrency ceiling is reached (caller retries).
CREATE OR REPLACE FUNCTION public.claim_scan_job(_job_id uuid, _max_running integer DEFAULT 25)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
  _running integer;
  _status text;
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;

  PERFORM pg_advisory_xact_lock(hashtext('scan_job_slots'));

  SELECT status INTO _status FROM public.scan_jobs WHERE id = _job_id AND user_id = _uid;
  IF _status IS NULL THEN RAISE EXCEPTION 'job_not_found'; END IF;
  IF _status <> 'queued' THEN RETURN false; END IF;

  -- Stale running jobs (worker died) free their slot after 3 minutes.
  UPDATE public.scan_jobs
    SET status = 'error', error_code = 'timeout', finished_at = now()
    WHERE status = 'running' AND started_at < now() - interval '3 minutes';

  SELECT count(*) INTO _running FROM public.scan_jobs WHERE status = 'running';
  IF _running >= GREATEST(_max_running, 1) THEN RETURN false; END IF;

  UPDATE public.scan_jobs
    SET status = 'running', started_at = now(), attempts = attempts + 1
    WHERE id = _job_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_scan_job(
  _job_id uuid, _status text, _result jsonb, _trade_id uuid, _error_code text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE _uid uuid := auth.uid();
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'not_authenticated'; END IF;
  IF _status NOT IN ('done','error','queued') THEN RAISE EXCEPTION 'invalid_status'; END IF;
  UPDATE public.scan_jobs
    SET status = _status,
        result = COALESCE(_result, result),
        trade_id = COALESCE(_trade_id, trade_id),
        error_code = _error_code,
        finished_at = CASE WHEN _status = 'queued' THEN NULL ELSE now() END,
        started_at = CASE WHEN _status = 'queued' THEN NULL ELSE started_at END
    WHERE id = _job_id AND user_id = _uid;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.claim_scan_job(uuid, integer) FROM anon;
REVOKE EXECUTE ON FUNCTION public.finish_scan_job(uuid, text, jsonb, uuid, text) FROM anon;