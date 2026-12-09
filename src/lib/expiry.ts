import { useEffect, useState } from "react";

/**
 * Automatic entry-validity window, in minutes.
 * Scalp (M1–M5) 15m · Single/M15 30m · Swing/H1 2h · Position/H4+ 8h.
 */
export const EXPIRY_WINDOW_MINUTES: Record<string, number> = {
  scalp: 15,
  single: 30,
  swing: 120,
  position: 480,
};

const DEFAULT_WINDOW = 30;

/** Window implied by the chart timeframe alone. */
function timeframeWindow(timeframe?: string | null): number | null {
  const tf = (timeframe ?? "").trim().toLowerCase();
  if (/^(m?1|1m|1min|m?3|3m|m?5|5m)$/.test(tf)) return 15;
  if (/^(m?15|15m|m?30|30m)$/.test(tf)) return 30;
  if (/^(h?1|1h|h?2|2h)$/.test(tf)) return 120;
  if (/^(h?4|4h|h?8|8h|h?12|12h|d1|1d|daily|w1|1w|mn|1mo)$/.test(tf)) return 480;
  return null;
}

export function expiryWindowMinutes(tradeType?: string | null, timeframe?: string | null) {
  const byType = EXPIRY_WINDOW_MINUTES[(tradeType ?? "").toLowerCase()] ?? null;
  const byTf = timeframeWindow(timeframe);
  if (byType == null && byTf == null) return DEFAULT_WINDOW;
  // When both are known the wider window wins, so a swing call read off an
  // H4 chart isn't cut short by its trade-type label.
  return Math.max(byType ?? 0, byTf ?? 0);
}

export function expiresAt(createdAt: string, tradeType?: string | null, timeframe?: string | null) {
  return new Date(createdAt).getTime() + expiryWindowMinutes(tradeType, timeframe) * 60_000;
}

/** Pending (resting-order) setups never expire sooner than this. */
export const PENDING_MIN_WINDOW_MINUTES = 15;

/**
 * Minutes implied by a free-text "next check" hint from the scan
 * (e.g. "recheck in 45 minutes", "next H1 candle close", "in 2 hours").
 */
export function parseNextCheckMinutes(nextCheck?: string | null): number | null {
  const s = (nextCheck ?? "").toLowerCase();
  if (!s.trim()) return null;
  const m = s.match(/(\d+(?:\.\d+)?)\s*(minutes?|mins?|m\b|hours?|hrs?|h\b|days?|d\b)/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = m[2];
  if (/^d/.test(unit)) return Math.min(n * 1440, 7 * 1440);
  if (/^h/.test(unit)) return Math.min(n * 60, 7 * 1440);
  return Math.min(n, 7 * 1440);
}

/**
 * Validity window for a posted pending setup: the longest of the 15-minute
 * floor, the timeframe/trade-type window, and the scan's own next-check hint.
 */
export function pendingWindowMinutes(
  tradeType?: string | null,
  timeframe?: string | null,
  nextCheck?: string | null,
) {
  return Math.max(
    PENDING_MIN_WINDOW_MINUTES,
    expiryWindowMinutes(tradeType, timeframe),
    parseNextCheckMinutes(nextCheck) ?? 0,
  );
}

export function pendingExpiresAt(
  createdAt: string,
  tradeType?: string | null,
  timeframe?: string | null,
  nextCheck?: string | null,
) {
  return new Date(createdAt).getTime() + pendingWindowMinutes(tradeType, timeframe, nextCheck) * 60_000;
}

export function formatCountdown(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${String(sec).padStart(2, "0")}s`;
  return `${sec}s`;
}

/** Human phrasing for the feed card, e.g. "12 mins remaining". */
export function formatRemainingLong(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h} hr${h === 1 ? "" : "s"} ${m} min${m === 1 ? "" : "s"} remaining`;
  if (m > 0) return `${m} min${m === 1 ? "" : "s"} remaining`;
  return `${s} sec${s === 1 ? "" : "s"} remaining`;
}

/**
 * Live countdown for a setup's entry window.
 * Ticks every second under a minute remaining, every 30s otherwise.
 */
export function useEntryWindow(args: {
  createdAt: string;
  tradeType?: string | null;
  timeframe?: string | null;
  enabled?: boolean;
  /** Explicit window override (used by pending setups). */
  windowMinutes?: number;
}) {
  const minutes = args.windowMinutes ?? expiryWindowMinutes(args.tradeType, args.timeframe);
  const target = new Date(args.createdAt).getTime() + minutes * 60_000;
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (args.enabled === false) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [target, args.enabled]);

  const remaining = target - now;
  return {
    expired: remaining <= 0,
    remainingMs: Math.max(0, remaining),
    label: formatCountdown(remaining),
    longLabel: formatRemainingLong(remaining),
    windowMinutes: minutes,
  };
}