-- Package C Activation 1: Native Android FCM Delivery Telemetry (Additive)
-- Local candidate migration (DO NOT APPLY TO PRODUCTION WITHOUT EXPLICIT APPROVAL).
-- Preserves all existing native_push_devices columns, constraints, and server-only RLS.

ALTER TABLE public.native_push_devices
  ADD COLUMN IF NOT EXISTS delivery_success_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS delivery_failure_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_delivered_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_delivery_error text,
  ADD COLUMN IF NOT EXISTS last_delivery_error_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_native_push_devices_delivered
  ON public.native_push_devices (last_delivered_at DESC)
  WHERE last_delivered_at IS NOT NULL;
