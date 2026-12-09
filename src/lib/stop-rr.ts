import { normalizePair } from "@/lib/scan-shared";

export type MinStopConfig = { xauusd: number; btcusd: number };
export const DEFAULT_MIN_STOP: MinStopConfig = { xauusd: 6, btcusd: 60 };
export const MIN_RR = 1.2;
export const FULL_RR = 1.5;
export const PENDING_MIN_RR = 1.3;

/** Minimum stop distance (price points) for the pair, or null when not configured. */
export function minStopFor(pair: string, cfg: MinStopConfig = DEFAULT_MIN_STOP): number | null {
  const p = normalizePair(pair);
  if (p === "XAUUSD") return cfg.xauusd > 0 ? cfg.xauusd : null;
  if (p === "BTCUSD" || p === "BTCUSDT" || p === "XBTUSD") return cfg.btcusd > 0 ? cfg.btcusd : null;
  return null;
}

const fmt = (n: number) => String(Math.round(n * 100000) / 100000);

export type StopRrInput = {
  pair: string;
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
 * 1) Widen the stop to the minimum distance from the zone's worst edge (the
 *    edge nearest the stop). 2) Recompute RR at the worst fill (Buy = zone
 *    high, Sell = zone low) to TP2 and apply the tiered gate.
 */
export function applyStopAndRr(i: StopRrInput, cfg: MinStopConfig = DEFAULT_MIN_STOP): StopRrResult {
  const lo = typeof i.zoneLow === "number" ? i.zoneLow : i.entry;
  const hi = typeof i.zoneHigh === "number" ? i.zoneHigh : i.entry;
  const zLow = Math.min(lo, hi);
  const zHigh = Math.max(lo, hi);
  const notes: string[] = [];
  let stop = i.stop;
  let widened = false;
  const min = minStopFor(i.pair, cfg);
  if (min != null) {
    const edge = i.isSell ? zHigh : zLow;
    const dist = i.isSell ? stop - edge : edge - stop;
    if (dist < min) {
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
  let tier: StopRrResult["tier"] = "full";
  let score = i.score;
  if (rr == null || rr < MIN_RR) {
    tier = "wait";
    notes.push(`Adjusted: reward:risk is ${rr ?? 0} (needs 1.2)`);
  } else if (rr < FULL_RR) {
    tier = "capped";
    if (typeof score === "number") score = Math.min(score, 60);
    notes.push(`Lower reward:risk setup (${rr})`);
  }
  return { stop, widened, rr, tier, score, notes };
}
