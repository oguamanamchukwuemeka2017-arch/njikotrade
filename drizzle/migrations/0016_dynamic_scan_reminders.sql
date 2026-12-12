-- Phase 6B-2: Database support for independent per-scan dynamic reminders
-- Adds reminder_type, delivery status, atomic processing_at claim timestamp,
-- and optional scan_job_id association to public.scan_alerts while preserving all
-- existing manual alert records, RLS policies, and permissions.

ALTER TABLE public.scan_alerts
  ADD COLUMN IF NOT EXISTS reminder_type text NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS processing_at timestamptz,
  ADD COLUMN IF NOT EXISTS scan_job_id uuid REFERENCES public.scan_jobs(id) ON DELETE SET NULL;

-- Align delivery status for historical records without changing notified_at,
-- dismissed, remind_at, or user preferences.
UPDATE public.scan_alerts
SET status = CASE
  WHEN notified_at IS NOT NULL THEN 'sent'
  WHEN dismissed = true THEN 'cancelled'
  ELSE 'pending'
END
WHERE status = 'pending'
  AND (notified_at IS NOT NULL OR dismissed = true);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.scan_alerts'::regclass
      AND conname = 'scan_alerts_reminder_type_check'
  ) THEN
    ALTER TABLE public.scan_alerts
      ADD CONSTRAINT scan_alerts_reminder_type_check
      CHECK (reminder_type IN ('manual', 'check_back', 'setup_expiry'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.scan_alerts'::regclass
      AND conname = 'scan_alerts_status_check'
  ) THEN
    ALTER TABLE public.scan_alerts
      ADD CONSTRAINT scan_alerts_status_check
      CHECK (status IN ('pending', 'processing', 'sent', 'cancelled', 'failed'));
  END IF;
END $$;

-- Selective index for atomic claiming and due-reminder dispatch.
CREATE INDEX IF NOT EXISTS idx_scan_alerts_status_due
  ON public.scan_alerts (status, remind_at)
  WHERE dismissed = false AND notified_at IS NULL;

-- Foreign key lookup index for scan_job_id.
CREATE INDEX IF NOT EXISTS idx_scan_alerts_scan_job_id
  ON public.scan_alerts (scan_job_id)
  WHERE scan_job_id IS NOT NULL;

-- Prevent duplicate active automatic reminders per queued scan_job_id and reminder_type.
CREATE UNIQUE INDEX IF NOT EXISTS uq_scan_alerts_active_job_type
  ON public.scan_alerts (scan_job_id, reminder_type)
  WHERE scan_job_id IS NOT NULL
    AND reminder_type IN ('check_back', 'setup_expiry')
    AND dismissed = false
    AND status IN ('pending', 'processing');

-- Prevent duplicate active automatic reminders per trade_id and reminder_type
-- (protects synchronous scans where scan_job_id is null, without restricting manual watches).
CREATE UNIQUE INDEX IF NOT EXISTS uq_scan_alerts_active_trade_type
  ON public.scan_alerts (trade_id, reminder_type)
  WHERE trade_id IS NOT NULL
    AND reminder_type IN ('check_back', 'setup_expiry')
    AND dismissed = false
    AND status IN ('pending', 'processing');
