-- Phase 6B-3 Stage 1: Delivery safety, retry backoff, notification idempotency,
-- and per-scan uniqueness for user-controlled scan reminders.
-- Preserves all status values ('pending', 'processing', 'sent', 'cancelled', 'failed'),
-- reminder_type values ('manual', 'check_back', 'setup_expiry'), existing rows, and manual alerts.

ALTER TABLE public.scan_alerts
  ADD COLUMN IF NOT EXISTS retry_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_retry_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error text,
  ADD COLUMN IF NOT EXISTS push_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_reason text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.scan_alerts'::regclass
      AND conname = 'scan_alerts_retry_count_check'
  ) THEN
    ALTER TABLE public.scan_alerts
      ADD CONSTRAINT scan_alerts_retry_count_check
      CHECK (retry_count >= 0);
  END IF;
END $$;

-- Scope trade-level fallback uniqueness to synchronous scans (scan_job_id IS NULL)
-- so multiple distinct scan_jobs referencing the same trade_id can each hold
-- independent active check_back / setup_expiry reminders via uq_scan_alerts_active_job_type.
DROP INDEX IF EXISTS public.uq_scan_alerts_active_trade_type;

CREATE UNIQUE INDEX uq_scan_alerts_active_trade_type
  ON public.scan_alerts (trade_id, reminder_type)
  WHERE trade_id IS NOT NULL
    AND scan_job_id IS NULL
    AND reminder_type IN ('check_back', 'setup_expiry')
    AND dismissed = false
    AND status IN ('pending', 'processing');

-- Selective index for bounded retry backoff polling.
CREATE INDEX IF NOT EXISTS idx_scan_alerts_retry_due
  ON public.scan_alerts (next_retry_at)
  WHERE dismissed = false
    AND notified_at IS NULL
    AND status = 'failed'
    AND next_retry_at IS NOT NULL;

-- Track the originating scan_alert on in-app notifications without cascading
-- deletion of historical notification inbox items.
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS scan_alert_id uuid REFERENCES public.scan_alerts(id) ON DELETE SET NULL;

-- Prevent duplicate in-app notification rows for the same scan alert across retries.
CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_scan_alert_id
  ON public.notifications (scan_alert_id)
  WHERE scan_alert_id IS NOT NULL;
