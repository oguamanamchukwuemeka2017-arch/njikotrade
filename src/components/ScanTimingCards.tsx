import { useEffect, useState } from "react";
import { AlarmClock, Clock3, TimerOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatWat, formatWatWithSeconds } from "@/lib/scan-timers";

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

/**
 * "Check back at HH:MM WAT (in N min)" — the single clock for WAIT,
 * CONDITIONAL and management results. Computed in code, never from AI text.
 */
export function CheckBackCard({ at, className }: { at: Date; className?: string }) {
  const now = useNow(1000);
  const remaining = at.getTime() - now;
  return (
    <div className={cn("rounded-2xl border border-primary/40 bg-primary/5 p-4", className)}>
      <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-widest text-primary">
        <Clock3 className="h-3.5 w-3.5" /> Check back
      </div>
      <div className="mt-1 text-lg font-black tabular-nums">
        Check back at {formatWat(at)} WAT{" "}
        <span className="text-sm font-semibold text-muted-foreground">
          {remaining > 0 ? `(in ${minutesUntil(remaining)} min)` : "(due now — run a fresh scan)"}
        </span>
      </div>
    </div>
  );
}

/**
 * Pending-order cancel-by clock. After the time passes the levels grey out
 * (the parent applies `muted`) and this card turns into a red EXPIRED badge.
 */
export function PendingValidUntilCard({
  until,
  onExpiredChange,
  className,
}: {
  until: Date;
  onExpiredChange?: (expired: boolean) => void;
  className?: string;
}) {
  const now = useNow(1000);
  const remaining = until.getTime() - now;
  const expired = remaining <= 0;
  useEffect(() => {
    onExpiredChange?.(expired);
  }, [expired, onExpiredChange]);
  if (expired) {
    return (
      <div
        className={cn(
          "flex items-start gap-2 rounded-2xl border border-destructive/50 bg-destructive/10 p-3 text-xs font-semibold text-destructive",
          className,
        )}
      >
        <TimerOff className="mt-0.5 h-4 w-4 shrink-0" />
        EXPIRED - cancel this order on your platform and scan again
      </div>
    );
  }
  return (
    <div className={cn("rounded-2xl border border-warning/50 bg-warning/5 p-3 text-[11px] leading-relaxed text-warning", className)}>
      <span className="font-bold tabular-nums">
        Valid until {formatWat(until)} WAT ({minutesUntil(remaining)} minutes).
      </span>{" "}
      If it has not filled by then, cancel it and scan again.
    </div>
  );
}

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
