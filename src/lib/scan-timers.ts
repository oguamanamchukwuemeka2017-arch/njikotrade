/**
 * Code-computed scan timing — never parsed from AI text.
 * All clocks are derived from the server scan timestamp and the chart
 * timeframe (detected_timeframe first, else the user-selected one), and are
 * displayed in WAT (Africa/Lagos).
 */

/** Chart timeframe length in minutes. Accepts "M1", "1m", "15M", "H1", "1H", "4h", "D1". */
export function timeframeMinutes(timeframe?: string | null): number | null {
  const tf = (timeframe ?? "").trim().toUpperCase().replace(/\s/g, "");
  if (!tf) return null;
  const m = tf.match(/^(\d+)(M|H|D)$/) ?? tf.match(/^(M|H|D)(\d+)$/);
  if (!m) return null;
  const n = Number(m[1] && /^\d+$/.test(m[1]) ? m[1] : m[2]);
  const unit = (m[1] && /^\d+$/.test(m[1]) ? m[2] : m[1]) as string;
  if (!Number.isFinite(n) || n <= 0) return null;
  if (unit === "M") return n;
  if (unit === "H") return n * 60;
  return n * 1440;
}

/** Next candle boundary (open == previous close) at or after `fromMs`, UTC-aligned. */
export function nextCandleOpen(fromMs: number, tfMinutes: number): number {
  const interval = tfMinutes * 60_000;
  return Math.ceil(fromMs / interval) * interval;
}

/** Next candle close strictly after `fromMs`. */
export function nextCandleClose(fromMs: number, tfMinutes: number): number {
  return nextCandleOpen(fromMs, tfMinutes);
}

/** Minutes after the scan before a WAIT setup should be re-checked. */
export const CHECK_BACK_WAIT_MIN: Record<string, number> = {
  M1: 5, M5: 15, M15: 45, M30: 60, H1: 120, H4: 480,
};

/** Minutes for CONDITIONAL plans and market BUY/SELL management checks. */
export const CHECK_BACK_MANAGE_MIN: Record<string, number> = {
  M1: 3, M5: 10, M15: 30, M30: 60, H1: 120, H4: 480,
};

function normalizedTfKey(timeframe?: string | null): string | null {
  const mins = timeframeMinutes(timeframe);
  if (mins == null) return null;
  const map: Record<number, string> = { 1: "M1", 5: "M5", 15: "M15", 30: "M30", 60: "H1", 240: "H4" };
  return map[mins] ?? null;
}

/**
 * Check-back time = scan time + interval, rounded UP to the next candle close
 * of the chart timeframe. Returns null when the timeframe is unknown.
 */
export function checkBackAt(args: {
  scannedAt: string | number | Date;
  timeframe?: string | null;
  kind: "wait" | "manage";
}): Date | null {
  const start = new Date(args.scannedAt).getTime();
  if (!Number.isFinite(start)) return null;
  const key = normalizedTfKey(args.timeframe);
  const tfMin = timeframeMinutes(args.timeframe);
  if (!key || tfMin == null) return null;
  const interval = (args.kind === "wait" ? CHECK_BACK_WAIT_MIN : CHECK_BACK_MANAGE_MIN)[key];
  return new Date(nextCandleClose(start + interval * 60_000, tfMin));
}

/** Resting LIMIT orders stay valid this long, by timeframe. */
export const PENDING_VALID_LIMIT_MIN: Record<string, number> = {
  M1: 15, M5: 30, M15: 90, M30: 180, H1: 180, H4: 480,
};

/** Resting STOP orders stay valid this long, by timeframe. */
export const PENDING_VALID_STOP_MIN: Record<string, number> = {
  M1: 10, M5: 20, M15: 60, M30: 120, H1: 120, H4: 240,
};

/** Authoritative pending-order validity duration in minutes, or null when timeframe is unknown. */
export function pendingValidMinutes(args: {
  timeframe?: string | null;
  orderType?: string | null;
}): number | null {
  const key = normalizedTfKey(args.timeframe);
  if (!key) return null;
  const isLimit = /limit/i.test(args.orderType ?? "");
  return (isLimit ? PENDING_VALID_LIMIT_MIN : PENDING_VALID_STOP_MIN)[key] ?? null;
}

/** Cancel-by time for a pending order; null when the timeframe is unknown. */
export function pendingValidUntil(args: {
  scannedAt: string | number | Date;
  timeframe?: string | null;
  orderType?: string | null;
}): Date | null {
  const start = new Date(args.scannedAt).getTime();
  if (!Number.isFinite(start)) return null;
  const minutes = pendingValidMinutes({ timeframe: args.timeframe, orderType: args.orderType });
  if (minutes == null) return null;
  return new Date(start + minutes * 60_000);
}

/** Binary contract expiry in minutes, by chart timeframe. */
export const BINARY_EXPIRY_MIN: Record<string, number> = {
  M1: 3, M5: 10, M15: 30, H1: 120,
};

/** Binary contracts never expire sooner than this. */
export const MIN_BINARY_CLOCK_SECONDS = 60;

/**
 * Binary place/expire clock. Place-at = the next candle open after the scan
 * finished; when under 20 seconds remain until that open, the following open
 * is used instead. Expiry = place-at + the timeframe's expiry minutes (never
 * under 60 seconds).
 */
export function binaryClock(args: {
  scannedAt: string | number | Date;
  timeframe?: string | null;
}): { placeAt: Date; expiresAt: Date } | null {
  const start = new Date(args.scannedAt).getTime();
  if (!Number.isFinite(start)) return null;
  const key = normalizedTfKey(args.timeframe);
  const tfMin = timeframeMinutes(args.timeframe);
  if (!key || tfMin == null) return null;
  let placeAt = nextCandleOpen(start, tfMin);
  if (placeAt - start < 20_000) placeAt += tfMin * 60_000;
  const expiryMin = BINARY_EXPIRY_MIN[key] ?? 3;
  const expiresAt = placeAt + Math.max(expiryMin * 60_000, MIN_BINARY_CLOCK_SECONDS * 1000);
  return { placeAt: new Date(placeAt), expiresAt: new Date(expiresAt) };
}

const watClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const watClockSeconds = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Africa/Lagos", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

/** "06:42" in WAT. */
export function formatWat(date: Date): string {
  return watClock.format(date);
}

/** "06:42:07" in WAT. */
export function formatWatWithSeconds(date: Date): string {
  return watClockSeconds.format(date);
}

/** True when the scan flags mark the chart as a broker-priced OTC feed. */
export function hasOtcFlag(flags: unknown): boolean {
  if (Array.isArray(flags)) return flags.some((f) => String(f).toLowerCase().includes("otc_feed"));
  if (typeof flags === "string") return flags.toLowerCase().includes("otc_feed");
  if (flags && typeof flags === "object") {
    return Object.values(flags as Record<string, unknown>).some((v) =>
      Array.isArray(v) ? v.some((f) => String(f).toLowerCase().includes("otc_feed")) : String(v).toLowerCase().includes("otc_feed"));
  }
  return false;
}
