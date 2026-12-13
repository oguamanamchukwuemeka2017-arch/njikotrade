import { useEffect, useState } from "react";
import {
  AlarmClock,
  Bell,
  BellOff,
  BellRing,
  CheckCircle2,
  Clock3,
  Loader2,
  ShieldAlert,
  TimerOff,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  formatReminderLocalTime,
  resolveIanaTimeZone,
  type ParsedScanReminder,
} from "@/lib/dynamic-scan-reminders";
import {
  getReminderPlatformNotice,
  type ReminderControlView,
} from "@/lib/scan-reminder-client";
import { sanitizeSafetyUserMessage } from "@/lib/result-display";
import { formatWat, formatWatWithSeconds } from "@/lib/scan-timers";
import { cn } from "@/lib/utils";

/** Ticking clock for the live countdowns. */
function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

function minutesUntil(ms: number) {
  return Math.max(0, Math.ceil(ms / 60_000));
}

export function ReminderActionControl({
  control,
  kindLabel,
  onActivate,
  onCancel,
  showControls,
}: {
  control?: ReminderControlView;
  kindLabel: string;
  onActivate?: () => void;
  onCancel?: () => void;
  showControls?: boolean;
}) {
  if (!showControls || !control) return null;

  const platformNotice =
    control.state === "notify_me" ||
    control.state === "reminder_set" ||
    control.state === "cancelled"
      ? getReminderPlatformNotice()
      : null;

  return (
    <div className="mt-3 space-y-1.5 border-t border-border/50 pt-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {control.state === "scheduling" ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled
            className="h-8 rounded-lg px-3 text-[11px] font-semibold"
          >
            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            Scheduling…
          </Button>
        ) : control.state === "delivered" ? (
          <span
            data-testid={`reminder-state-${kindLabel}`}
            className="inline-flex items-center gap-1.5 rounded-lg border border-success/40 bg-success/10 px-2.5 py-1 text-[11px] font-bold text-success"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            Delivered
          </span>
        ) : control.state === "reminder_set" ? (
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid={`reminder-state-${kindLabel}`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-2.5 py-1 text-[11px] font-bold text-primary"
            >
              <BellRing className="h-3.5 w-3.5" />
              Reminder set
            </span>
            {onCancel && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={onCancel}
                className="h-7 rounded-lg border border-border/60 px-2.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground"
              >
                <BellOff className="mr-1 h-3 w-3" />
                Cancel
              </Button>
            )}
          </div>
        ) : control.state === "permission_denied" ? (
          <span
            data-testid={`reminder-state-${kindLabel}`}
            className="inline-flex items-center gap-1.5 rounded-lg border border-destructive/40 bg-destructive/10 px-2.5 py-1 text-[11px] font-bold text-destructive"
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            Permission denied
          </span>
        ) : control.state === "unavailable" ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled
            data-testid={`reminder-state-${kindLabel}`}
            className="h-8 rounded-lg border-border/60 px-2.5 text-[11px] font-semibold text-muted-foreground opacity-75"
          >
            <BellOff className="mr-1.5 h-3.5 w-3.5" />
            Unavailable
          </Button>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {control.state === "cancelled" && (
              <span
                data-testid={`reminder-state-${kindLabel}`}
                className="inline-flex items-center gap-1 rounded-lg border border-border/60 bg-background px-2 py-1 text-[11px] font-semibold text-muted-foreground"
              >
                Cancelled
              </span>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onActivate}
              disabled={!onActivate}
              aria-label={`Notify me for ${kindLabel}`}
              className="h-8 rounded-lg border-primary/40 bg-background px-3 text-[11px] font-bold text-primary hover:bg-primary/10"
            >
              <Bell className="mr-1.5 h-3.5 w-3.5" />
              Notify me
            </Button>
          </div>
        )}
      </div>

      {control.reason && (
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          {sanitizeSafetyUserMessage(control.reason) ?? control.reason}
        </p>
      )}
      {platformNotice && (
        <p className="text-[11px] leading-relaxed text-muted-foreground">{platformNotice}</p>
      )}
    </div>
  );
}

/**
 * Check Back card: displays the AI-derived check-back deadline (from
 * `dynamic-scan-reminders.ts`) or qualitative guidance when no fixed time is
 * returned, plus an explicit user-controlled "Notify me" bell.
 */
export function CheckBackCard({
  at: _at,
  parsedReminder,
  qualitativeNote,
  reminderControl,
  onActivate,
  onCancel,
  showControls = false,
  className,
}: {
  at?: Date | null;
  parsedReminder?: ParsedScanReminder | null;
  qualitativeNote?: string | null;
  reminderControl?: ReminderControlView;
  onActivate?: () => void;
  onCancel?: () => void;
  showControls?: boolean;
  className?: string;
}) {
  const now = useNow(1000);
  const serverScheduledAt =
    reminderControl?.alert &&
    (reminderControl.state === "reminder_set" || reminderControl.state === "delivered") &&
    reminderControl.alert.remind_at
      ? new Date(reminderControl.alert.remind_at)
      : null;
  const targetAt =
    serverScheduledAt && Number.isFinite(serverScheduledAt.getTime())
      ? serverScheduledAt
      : parsedReminder?.remindAt ?? null;
  const formattedLocal =
    targetAt && parsedReminder
      ? formatReminderLocalTime(targetAt, parsedReminder.timeZone)
      : targetAt
        ? formatReminderLocalTime(targetAt, "Africa/Lagos")
        : null;
  const trimmedNote = typeof qualitativeNote === "string" ? qualitativeNote.trim() : "";

  if (!targetAt && !trimmedNote && !showControls) return null;

  const remaining = targetAt ? targetAt.getTime() - now : 0;

  return (
    <div className={cn("rounded-2xl border border-primary/40 bg-primary/5 p-4", className)}>
      <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-widest text-primary">
        <Clock3 className="h-3.5 w-3.5" /> Check back
      </div>

      {targetAt ? (
        <div className="mt-1 text-lg font-black tabular-nums">
          Check back at {formattedLocal ?? `${formatWat(targetAt)} WAT`}{" "}
          <span className="text-sm font-semibold text-muted-foreground">
            {remaining > 0 ? `(in ${minutesUntil(remaining)} min)` : "(due now — run a fresh scan)"}
          </span>
        </div>
      ) : null}

      {trimmedNote && (
        <p className="mt-1.5 text-xs leading-relaxed text-foreground/90">{trimmedNote}</p>
      )}

      {targetAt && (
        <p className="mt-1.5 text-[11px] leading-relaxed text-muted-foreground">
          Reminds you to revisit and reassess the chart — never triggers an automatic scan or trade.
        </p>
      )}

      <ReminderActionControl
        control={reminderControl}
        kindLabel="check_back"
        onActivate={onActivate}
        onCancel={onCancel}
        showControls={showControls}
      />
    </div>
  );
}

/**
 * Setup Expiry / Pending-order cancel-by clock. Uses `dynamic-scan-reminders.ts`
 * for authoritative notification deadlines; keeps existing visual expiry &
 * `onExpiredChange` callback intact without ever inventing a notification deadline.
 */
export function PendingValidUntilCard({
  until,
  parsedReminder,
  userTimeZone,
  onExpiredChange,
  reminderControl,
  onActivate,
  onCancel,
  showControls = false,
  className,
}: {
  until?: Date | null;
  parsedReminder?: ParsedScanReminder | null;
  userTimeZone?: string | null;
  onExpiredChange?: (expired: boolean) => void;
  reminderControl?: ReminderControlView;
  onActivate?: () => void;
  onCancel?: () => void;
  showControls?: boolean;
  className?: string;
}) {
  const now = useNow(1000);
  const serverScheduledAt =
    reminderControl?.alert &&
    (reminderControl.state === "reminder_set" || reminderControl.state === "delivered") &&
    reminderControl.alert.remind_at
      ? new Date(reminderControl.alert.remind_at)
      : null;
  const displayAt =
    serverScheduledAt && Number.isFinite(serverScheduledAt.getTime())
      ? serverScheduledAt
      : parsedReminder?.remindAt ?? until ?? null;
  const remaining = displayAt ? displayAt.getTime() - now : 0;
  const expired = displayAt ? remaining <= 0 : false;

  useEffect(() => {
    onExpiredChange?.(expired);
  }, [expired, onExpiredChange]);

  if (!displayAt && !showControls) return null;

  const targetZone =
    parsedReminder?.timeZone ?? resolveIanaTimeZone(userTimeZone) ?? "Africa/Lagos";
  const formattedLocal = displayAt ? formatReminderLocalTime(displayAt, targetZone) : null;

  if (expired) {
    return (
      <div
        className={cn(
          "rounded-2xl border border-destructive/50 bg-destructive/10 p-3 text-xs font-semibold text-destructive",
          className,
        )}
      >
        <div className="flex items-start gap-2">
          <AlarmClock className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <div>EXPIRED - cancel this order on your platform and scan again</div>
            <p className="mt-0.5 text-[11px] font-normal text-destructive/90">
              Setup has expired — reassess the chart before acting.
            </p>
          </div>
        </div>
        <ReminderActionControl
          control={reminderControl}
          kindLabel="setup_expiry"
          onActivate={onActivate}
          onCancel={onCancel}
          showControls={showControls}
        />
      </div>
    );
  }

  return (
    <div
      className={cn(
        "rounded-2xl border border-warning/50 bg-warning/5 p-3.5 text-[11px] leading-relaxed text-warning",
        className,
      )}
    >
      <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-widest text-warning">
        <AlarmClock className="h-3.5 w-3.5" /> Setup expiry
      </div>
      {displayAt && formattedLocal && (
        <div className="mt-1">
          <span className="text-xs font-bold tabular-nums">
            Valid until {formattedLocal} ({minutesUntil(remaining)} minutes).
          </span>{" "}
          If it has not filled by then, cancel it and scan again.
        </div>
      )}
      <p className="mt-1 text-[11px] text-muted-foreground">
        Notifies you when the setup expires so you can reassess before acting.
      </p>
      <ReminderActionControl
        control={reminderControl}
        kindLabel="setup_expiry"
        onActivate={onActivate}
        onCancel={onCancel}
        showControls={showControls}
      />
    </div>
  );
}

export const SetupExpiryCard = PendingValidUntilCard;

/**
 * Binary contract clock: "Place at HH:MM:00 - Expires HH:MM:00" with a live
 * seconds countdown. 15 seconds after place-at the call is missed.
 */
export function BinaryClockCard({
  placeAt,
  expiresAt,
  className,
}: {
  placeAt: Date;
  expiresAt: Date;
  className?: string;
}) {
  const now = useNow(1000);
  const missed = now > placeAt.getTime() + 15_000;
  if (missed) {
    return (
      <div
        className={cn(
          "flex items-start gap-2 rounded-2xl border border-destructive/50 bg-destructive/10 p-3 text-xs font-semibold text-destructive",
          className,
        )}
      >
        <TimerOff className="mt-0.5 h-4 w-4 shrink-0" />
        Missed - scan again
      </div>
    );
  }
  const toPlace = placeAt.getTime() - now;
  const toExpiry = expiresAt.getTime() - now;
  const seconds = Math.max(0, Math.floor((toPlace > 0 ? toPlace : toExpiry) / 1000));
  return (
    <div className={cn("rounded-2xl border border-primary/40 bg-primary/5 p-4", className)}>
      <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-widest text-primary">
        <AlarmClock className="h-3.5 w-3.5" /> Binary clock
      </div>
      <div className="mt-1 text-lg font-black tabular-nums">
        Place at {formatWatWithSeconds(placeAt)} - Expires {formatWatWithSeconds(expiresAt)}
      </div>
      <div className="mt-1 text-[11px] font-semibold text-muted-foreground tabular-nums">
        {toPlace > 0
          ? `Candle opens in ${seconds}s`
          : toExpiry > 0
            ? `Contract window closes in ${seconds}s`
            : "Window closing — scan again for the next candle"}
      </div>
    </div>
  );
}

/** Amber banner for broker-priced OTC charts (weekend Quotex-style feeds). */
export function OtcFeedBanner({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "rounded-2xl border border-amber-500/50 bg-amber-500/10 p-3 text-xs font-semibold text-amber-400",
        className,
      )}
    >
      OTC chart: prices are set by your broker, not the live market.
    </div>
  );
}
