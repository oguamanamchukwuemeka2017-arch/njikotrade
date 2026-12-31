import { normalizePair } from "@/lib/scan-shared";

export type MinStopConfig = { xauusd: number; btcusd: number };
export const DEFAULT_MIN_STOP: MinStopConfig = { xauusd: 6, btcusd: 60 };
export const MIN_RR = 1.2;
export const FULL_RR = 1.5;
export const PENDING_MIN_RR = 1.3;
export const STANDARD_MIN_RR = 1.5;
export const PROP_FIRM_MIN_RR = 2.0;

export type TimeframeFloorKey = "M5" | "M15" | "M30" | "H1" | "H4";

/**
 * Master Prompt v39.0 Part 5 timeframe-specific hard stop floors.
 * M5 Gold = 6.0 points, M15 = 12.0, M30 = 18.0, H1 = 25.0, H4 = 50.0.
 * Unspecified timeframes (e.g., M1, D1) return null so no unverified floor is invented.
 */
export const TIMEFRAME_STOP_FLOORS: Record<"XAUUSD" | "XAGUSD" | "BTCUSD", Record<TimeframeFloorKey, number>> = {
  XAUUSD: { M5: 6, M15: 12, M30: 18, H1: 25, H4: 50 },
  XAGUSD: { M5: 0.15, M15: 0.2, M30: 0.25, H1: 0.3, H4: 0.6 },
  BTCUSD: { M5: 60, M15: 100, M30: 150, H1: 250, H4: 500 },
};

export function normalizeTimeframeFloorKey(timeframe?: string | null): TimeframeFloorKey | null {
  const tf = String(timeframe ?? "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (tf === "M5" || tf === "5M" || tf === "5") return "M5";
  if (tf === "M15" || tf === "15M" || tf === "15") return "M15";
  if (tf === "M30" || tf === "30M" || tf === "30") return "M30";
  if (tf === "H1" || tf === "1H" || tf === "60") return "H1";
  if (tf === "H4" || tf === "4H" || tf === "240") return "H4";
  return null;
}

export function minRrForAccount(opts?: {
  isPropFirm?: boolean;
  pending?: boolean;
  strictV39?: boolean;
}): number {
  if (opts?.strictV39) {
    return opts.isPropFirm ? PROP_FIRM_MIN_RR : STANDARD_MIN_RR;
  }
  return opts?.pending ? PENDING_MIN_RR : MIN_RR;
}

/** Minimum stop distance (price points) for the pair and optional timeframe, or null when not configured. */
export function minStopFor(
  pair: string,
  cfg: MinStopConfig = DEFAULT_MIN_STOP,
  timeframe?: string | null,
): number | null {
  const p = normalizePair(pair);
  const tfKey = normalizeTimeframeFloorKey(timeframe);
  if (p === "XAUUSD") {
    const cfgFloor = cfg.xauusd > 0 ? cfg.xauusd : 0;
    const tfFloor = tfKey ? TIMEFRAME_STOP_FLOORS.XAUUSD[tfKey] : 0;
    const eff = Math.max(cfgFloor, tfFloor);
    return eff > 0 ? eff : null;
  }
  if (p === "XAGUSD") {
    return tfKey ? TIMEFRAME_STOP_FLOORS.XAGUSD[tfKey] : null;
  }
  if (p === "BTCUSD" || p === "BTCUSDT" || p === "XBTUSD") {
    const cfgFloor = cfg.btcusd > 0 ? cfg.btcusd : 0;
    const tfFloor = tfKey ? TIMEFRAME_STOP_FLOORS.BTCUSD[tfKey] : 0;
    const eff = Math.max(cfgFloor, tfFloor);
    return eff > 0 ? eff : null;
  }
  return null;
}

const fmt = (n: number) => String(Math.round(n * 100000) / 100000);

export type StopRrInput = {
  pair: string;
  timeframe?: string | null;
  isPropFirm?: boolean;
  isSell: boolean;
  entry: number;
  stop: number;
  tp2: number;
  zoneLow?: number | null;
  zoneHigh?: number | null;
  score?: number | null;
};

export type StopRrResult = {
  stop: number;
  widened: boolean;
  rr: number | null;
  tier: "full" | "capped" | "wait";
  score: number | null | undefined;
  notes: string[];
};

/**
 * Validates stop distance against the timeframe floor and recomputes worst-fill R:R.
 * In strictV39 mode (default for Track A when allowSilentWiden is false), sub-floor stops
 * are rejected as tier="wait" instead of silently widening SL or extending targets without
 * structural revalidation.
 */
export function applyStopAndRr(
  i: StopRrInput,
  cfg: MinStopConfig = DEFAULT_MIN_STOP,
  opts?: { strictV39?: boolean; allowSilentWiden?: boolean },
): StopRrResult {
  const lo = typeof i.zoneLow === "number" ? i.zoneLow : i.entry;
  const hi = typeof i.zoneHigh === "number" ? i.zoneHigh : i.entry;
  const zLow = Math.min(lo, hi);
  const zHigh = Math.max(lo, hi);
  const notes: string[] = [];
  let stop = i.stop;
  let widened = false;
  const allowWiden = opts?.allowSilentWiden ?? !opts?.strictV39;
  const min = minStopFor(i.pair, cfg, i.timeframe);
  if (min != null) {
    const edge = i.isSell ? zHigh : zLow;
    const dist = i.isSell ? stop - edge : edge - stop;
    if (dist + 1e-8 < min) {
      if (!allowWiden) {
        const fill = i.isSell ? zLow : zHigh;
        const risk = Math.abs(fill - stop);
        const reward = i.isSell ? fill - i.tp2 : i.tp2 - fill;
        const rawRr = risk > 0 ? Math.round((reward / risk) * 100) / 100 : null;
        notes.push(
          `Stop distance ${fmt(dist)} is below minimum floor ${min}${i.timeframe ? ` (${i.timeframe})` : ""}; rejected without silent widening`,
        );
        return { stop, widened: false, rr: rawRr, tier: "wait", score: i.score, notes };
      }
      stop = i.isSell ? edge + min : edge - min;
      stop = Math.round(stop * 100000) / 100000;
      widened = true;
      notes.push(`Stop widened to ${fmt(stop)} to absorb spread/noise`);
    }
  }
  const fill = i.isSell ? zLow : zHigh;
  const risk = Math.abs(fill - stop);
  const reward = i.isSell ? fill - i.tp2 : i.tp2 - fill;
  const rr = risk > 0 ? Math.round((reward / risk) * 100) / 100 : null;
  const minRr = minRrForAccount({ isPropFirm: i.isPropFirm, strictV39: opts?.strictV39 });
  const fullRr = opts?.strictV39 ? minRr : FULL_RR;
  let tier: StopRrResult["tier"] = "full";
  let score = i.score;
  if (rr == null || rr < minRr) {
    tier = "wait";
    notes.push(`Adjusted: reward:risk is ${rr ?? 0} (needs ${minRr})`);
  } else if (rr < fullRr) {
    tier = "capped";
    if (typeof score === "number") score = Math.min(score, 60);
    notes.push(`Lower reward:risk setup (${rr})`);
  }
  return { stop, widened, rr, tier, score, notes };
}
