-- Phase 7D: Dedicated Community Outcome Reminders lifecycle, delivery safety,
-- notification deep-linking support, and creator-only notification preference.
-- Kept strictly isolated from public.scan_alerts (Check Back, Setup Expiry, manual).

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS community_outcome_reminders boolean NOT NULL DEFAULT true;

UPDATE public.profiles
SET community_outcome_reminders = false
WHERE auto_scan_reminders IS FALSE
  AND community_outcome_reminders IS TRUE;

CREATE TABLE IF NOT EXISTS public.community_outcome_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trade_id uuid NOT NULL REFERENCES public.trades(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  pair text NOT NULL,
  trade_type text NOT NULL DEFAULT 'Single',
  timeframe text,
  cycle_number integer NOT NULL DEFAULT 1 CHECK (cycle_number >= 1),
  reminder_stage text NOT NULL DEFAULT 'initial_open'
    CHECK (reminder_stage IN ('initial_open', 'still_running', 'in_trade', 'follow_up')),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'sent', 'cancelled', 'failed')),
  remind_at timestamptz NOT NULL,
  processing_at timestamptz,
  notified_at timestamptz,
  push_sent_at timestamptz,
  dismissed boolean NOT NULL DEFAULT false,
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  next_retry_at timestamptz,
  last_error text,
  cancelled_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_community_reminders_trade_cycle UNIQUE (trade_id, cycle_number)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_community_reminders_active_trade
  ON public.community_outcome_reminders (trade_id)
  WHERE dismissed = false
    AND notified_at IS NULL
    AND status IN ('pending', 'processing', 'failed');

CREATE INDEX IF NOT EXISTS idx_community_reminders_due
  ON public.community_outcome_reminders (remind_at, next_retry_at)
  WHERE dismissed = false
    AND notified_at IS NULL
    AND status IN ('pending', 'processing', 'failed');

CREATE INDEX IF NOT EXISTS idx_community_reminders_user_trade
  ON public.community_outcome_reminders (user_id, trade_id, created_at DESC);

ALTER TABLE public.community_outcome_reminders ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'community_outcome_reminders'
      AND policyname = 'Users read own community outcome reminders'
  ) THEN
    CREATE POLICY "Users read own community outcome reminders"
      ON public.community_outcome_reminders
      FOR SELECT
      TO authenticated
      USING (auth.uid() = user_id);
  END IF;
END $$;

REVOKE ALL ON TABLE public.community_outcome_reminders FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.community_outcome_reminders TO authenticated;
GRANT ALL ON TABLE public.community_outcome_reminders TO service_role;

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS community_reminder_id uuid
  REFERENCES public.community_outcome_reminders(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_community_reminder_id
  ON public.notifications (community_reminder_id)
  WHERE community_reminder_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.community_outcome_cadence(
  _trade_type text,
  _timeframe text
)
RETURNS TABLE(initial_delay interval, follow_up_delay interval)
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO 'public'
AS $function$
DECLARE
  _tt text := LOWER(BTRIM(COALESCE(_trade_type, '')));
  _tf text := LOWER(BTRIM(COALESCE(_timeframe, '')));
BEGIN
  IF _tt = 'scalp' THEN
    initial_delay := interval '2 hours';
    follow_up_delay := interval '4 hours';
  ELSIF _tt = 'swing' THEN
    initial_delay := interval '12 hours';
    follow_up_delay := interval '24 hours';
  ELSIF _tt = 'position' THEN
    initial_delay := interval '24 hours';
    follow_up_delay := interval '48 hours';
  ELSIF _tf ~ '^(1|3|5|15|30)m$' THEN
    initial_delay := interval '2 hours';
    follow_up_delay := interval '4 hours';
  ELSIF _tf ~ '^(4h|6h|8h|12h|1d|d1)$' THEN
    initial_delay := interval '12 hours';
    follow_up_delay := interval '24 hours';
  ELSIF _tf ~ '^(1w|w1|1mth|1mo|mn)$' THEN
    initial_delay := interval '24 hours';
    follow_up_delay := interval '48 hours';
  ELSE
    initial_delay := interval '4 hours';
    follow_up_delay := interval '8 hours';
  END IF;
  RETURN NEXT;
END;
$function$;

REVOKE ALL ON FUNCTION public.community_outcome_cadence(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.community_outcome_cadence(text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.sync_community_outcome_reminders()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _now timestamptz := now();
  _eligible boolean;
  _newly_shared boolean := false;
  _state_refreshed boolean := false;
  _prefs_enabled boolean := true;
  _initial interval;
  _followup interval;
  _stage text;
  _max_cycle int;
  _rescheduled_id uuid;
BEGIN
  _eligible :=
    NEW.shared IS TRUE
    AND NEW.unpublished_at IS NULL
    AND NEW.settled_at IS NULL
    AND NEW.user_outcome IS NULL
    AND COALESCE(NEW.invalidation_triggered, false) IS FALSE
    AND UPPER(BTRIM(COALESCE(NEW.status, ''))) NOT IN (
      'WIN', 'LOSS', 'BE', 'VOID', 'CANCELLED', 'CLOSED', 'EXPIRED'
    )
    AND UPPER(BTRIM(COALESCE(NEW.trade_bias, ''))) NOT IN (
      'WAIT', 'NO_TRADE', 'CONDITIONAL'
    );

  IF NOT _eligible THEN
    IF TG_OP = 'UPDATE' AND (
      OLD.shared IS DISTINCT FROM NEW.shared
      OR OLD.unpublished_at IS DISTINCT FROM NEW.unpublished_at
      OR OLD.settled_at IS DISTINCT FROM NEW.settled_at
      OR OLD.user_outcome IS DISTINCT FROM NEW.user_outcome
      OR OLD.status IS DISTINCT FROM NEW.status
      OR OLD.invalidation_triggered IS DISTINCT FROM NEW.invalidation_triggered
      OR OLD.trade_bias IS DISTINCT FROM NEW.trade_bias
    ) THEN
      UPDATE public.community_outcome_reminders
      SET status = 'cancelled',
          dismissed = true,
          processing_at = NULL,
          next_retry_at = NULL,
          cancelled_reason = CASE
            WHEN NEW.shared IS NOT TRUE OR NEW.unpublished_at IS NOT NULL THEN 'unpublished'
            WHEN COALESCE(NEW.invalidation_triggered, false) THEN 'setup_invalidated'
            WHEN NEW.user_outcome IS NOT NULL
              OR NEW.settled_at IS NOT NULL
              OR UPPER(BTRIM(COALESCE(NEW.status, ''))) IN ('WIN', 'LOSS', 'BE', 'VOID')
              THEN 'outcome_finalized'
            ELSE 'trade_closed'
          END,
          updated_at = _now
      WHERE trade_id = NEW.id
        AND dismissed = false
        AND status IN ('pending', 'processing', 'failed');
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    _newly_shared := true;
  ELSE
    _newly_shared := (OLD.shared IS NOT TRUE AND NEW.shared IS TRUE);
    _state_refreshed := (
      OLD.execution_state IS DISTINCT FROM NEW.execution_state
      OR OLD.execution_updated_at IS DISTINCT FROM NEW.execution_updated_at
    );
  END IF;

  IF NOT _newly_shared AND NOT _state_refreshed THEN
    RETURN NEW;
  END IF;

  SELECT (
    COALESCE(p.community_outcome_reminders, true)
    AND COALESCE(p.auto_scan_reminders, true)
  )
  INTO _prefs_enabled
  FROM public.profiles p
  WHERE p.id = NEW.user_id;

  IF NOT COALESCE(_prefs_enabled, true) THEN
    UPDATE public.community_outcome_reminders
    SET status = 'cancelled',
        dismissed = true,
        processing_at = NULL,
        next_retry_at = NULL,
        cancelled_reason = 'notifications_disabled',
        updated_at = _now
    WHERE trade_id = NEW.id
      AND dismissed = false
      AND status IN ('pending', 'processing', 'failed');
    RETURN NEW;
  END IF;

  SELECT c.initial_delay, c.follow_up_delay
  INTO _initial, _followup
  FROM public.community_outcome_cadence(NEW.trade_type, NEW.timeframe) c;

  IF _newly_shared THEN
    INSERT INTO public.community_outcome_reminders (
      trade_id,
      user_id,
      pair,
      trade_type,
      timeframe,
      cycle_number,
      reminder_stage,
      status,
      remind_at,
      updated_at
    )
    VALUES (
      NEW.id,
      NEW.user_id,
      NEW.pair,
      COALESCE(NULLIF(BTRIM(NEW.trade_type), ''), 'Single'),
      NEW.timeframe,
      1,
      CASE WHEN NEW.execution_state = 'IN_TRADE' THEN 'in_trade' ELSE 'initial_open' END,
      'pending',
      _now + CASE WHEN NEW.execution_state = 'IN_TRADE' THEN _followup ELSE _initial END,
      _now
    )
    ON CONFLICT DO NOTHING;
    RETURN NEW;
  END IF;

  -- Creator selected IN_TRADE ("I'm already on the trade") or OPEN ("Still running"):
  _stage := CASE WHEN NEW.execution_state = 'IN_TRADE' THEN 'in_trade' ELSE 'still_running' END;

  UPDATE public.community_outcome_reminders
  SET reminder_stage = _stage,
      status = 'pending',
      remind_at = _now + _followup,
      processing_at = NULL,
      retry_count = 0,
      next_retry_at = NULL,
      last_error = NULL,
      updated_at = _now
  WHERE trade_id = NEW.id
    AND dismissed = false
    AND notified_at IS NULL
    AND status IN ('pending', 'failed')
  RETURNING id INTO _rescheduled_id;

  IF _rescheduled_id IS NOT NULL THEN
    RETURN NEW;
  END IF;

  UPDATE public.community_outcome_reminders
  SET status = 'cancelled',
      dismissed = true,
      processing_at = NULL,
      next_retry_at = NULL,
      cancelled_reason = 'superseded_by_creator_update',
      updated_at = _now
  WHERE trade_id = NEW.id
    AND dismissed = false
    AND status = 'processing';

  SELECT COALESCE(MAX(cycle_number), 0)
  INTO _max_cycle
  FROM public.community_outcome_reminders
  WHERE trade_id = NEW.id;

  IF _max_cycle < 6 THEN
    INSERT INTO public.community_outcome_reminders (
      trade_id,
      user_id,
      pair,
      trade_type,
      timeframe,
      cycle_number,
      reminder_stage,
      status,
      remind_at,
      updated_at
    )
    VALUES (
      NEW.id,
      NEW.user_id,
      NEW.pair,
      COALESCE(NULLIF(BTRIM(NEW.trade_type), ''), 'Single'),
      NEW.timeframe,
      _max_cycle + 1,
      _stage,
      'pending',
      _now + _followup,
      _now
    )
    ON CONFLICT DO NOTHING;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.sync_community_outcome_reminders() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_sync_community_outcome_reminders ON public.trades;
CREATE TRIGGER trg_sync_community_outcome_reminders
  AFTER INSERT OR UPDATE ON public.trades
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_community_outcome_reminders();
