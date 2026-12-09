import { normalizePair } from "@/lib/scan-shared";

/**
 * Single source of truth for lot sizing. Used by BOTH the scan result's
 * "Suggested lot size (automatic)" and the feed card lot size — the AI's own
 * lot_size is ignored.
 *
 * cash_risk = balance x effective_risk_pct / 100
 * effective_risk_pct = (prop firm ? min(risk_pct, 0.5) : risk_pct)
 *   x profile multiplier (Safe 0.5, Balanced 1, Aggressive 1.5),
 *   halved when throttle is active.
 * stop_distance = |worst_fill_entry - stop_loss| (worst fill = entry zone high
 *   for buys, zone low for sells; pending orders use the trigger price).
 * lot = cash_risk / (stop_distance x point_value), rounded DOWN to 0.01.
 */

/** USD point value per 1.00 lot, by instrument. */
export function pointValuePerLot(pair: string, market?: string | null): number | null {
  const p = normalizePair(pair);
  if (p === "XAUUSD") return 100;
  if (p === "XAGUSD") return 5000;
  if (p === "BTCUSD" || p === "BTCUSDT" || p === "XBTUSD") return 1;
  if (p === "NAS100" || p === "US30" || p === "US500") return 1;
  // USD-quoted forex: 6-letter symbol ending in USD.
  if (/^[A-Z]{6}$/.test(p) && p.endsWith("USD")) return 100_000;
  return null; // not listed — caller keeps previous behavior
}

export const PROFILE_MULTIPLIER = { Safe: 0.5, Balanced: 1, Aggressive: 1.5 } as const;
export type LotRiskProfile = keyof typeof PROFILE_MULTIPLIER;

export type LotSizeInput = {
  pair: string;
  market?: string | null;
  /** Account balance in USD. */
  balance?: number | null;
  riskPct?: number | null;
  riskProfile?: LotRiskProfile | string | null;
  isPropFirm?: boolean;
  throttleActive?: boolean;
  accountCurrency?: string | null;
  /** Live entry, or pending trigger price for resting orders. */
  entry?: number | null;
  stopLoss?: number | null;
  isSell?: boolean;
  entryZoneLow?: number | null;
  entryZoneHigh?: number | null;
};

export type LotSizeResult = {
  /** Lot rounded down to 0.01, or null when sizing is not applicable. */
  lot: number | null;
  /** True when the math produced a lot below the 0.01 broker minimum. */
  belowMinimum: boolean;
};

export function computeLotSize(i: LotSizeInput): LotSizeResult {
  const none: LotSizeResult = { lot: null, belowMinimum: false };
  // Rule 5: unlisted instrument, non-USD account, or no live entry → no opinion.
  if ((i.accountCurrency ?? "USD").toUpperCase() !== "USD") return none;
  const pointValue = pointValuePerLot(i.pair, i.market);
  if (pointValue == null) return none;
  const entry = typeof i.entry === "number" && Number.isFinite(i.entry) ? i.entry : null;
  const sl = typeof i.stopLoss === "number" && Number.isFinite(i.stopLoss) ? i.stopLoss : null;
  if (entry == null || sl == null) return none;

  const balance = Number(i.balance);
  const riskPct = Number(i.riskPct);
  if (!Number.isFinite(balance) || balance <= 0 || !Number.isFinite(riskPct) || riskPct <= 0)
    return none;

  // Worst fill: zone high for buys, zone low for sells; fall back to entry.
  const lo = typeof i.entryZoneLow === "number" ? i.entryZoneLow : entry;
  const hi = typeof i.entryZoneHigh === "number" ? i.entryZoneHigh : entry;
  const worstFill = i.isSell ? Math.min(lo, hi) : Math.max(lo, hi);
  const stopDistance = Math.abs(worstFill - sl);
  if (stopDistance <= 0) return none;

  const basePct = i.isPropFirm ? Math.min(riskPct, 0.5) : riskPct;
  const mult =
    PROFILE_MULTIPLIER[
      (String(i.riskProfile ?? "Balanced").trim() as LotRiskProfile) in PROFILE_MULTIPLIER
        ? (String(i.riskProfile ?? "Balanced").trim() as LotRiskProfile)
        : "Balanced"
    ];
  let effectivePct = basePct * mult;
  if (i.throttleActive) effectivePct /= 2;

  const cashRisk = (balance * effectivePct) / 100;
  const raw = cashRisk / (stopDistance * pointValue);
  if (!Number.isFinite(raw) || raw <= 0) return none;
  const lot = Math.floor(raw * 100) / 100; // rounded DOWN to 0.01
  if (lot < 0.01) return { lot: null, belowMinimum: true };
  return { lot, belowMinimum: false };
}

/**
 * Back-compat wrapper used by the share-card renderer: plain account/risk
 * sizing with no prop-firm, profile or throttle adjustments.
 */
export function suggestedLot(args: {
  pair: string;
  market?: string | null;
  entry?: number | null;
  sl?: number | null;
  accountSize?: number | null;
  riskPct?: number | null;
}): number | null {
  const r = computeLotSize({
    pair: args.pair,
    market: args.market,
    balance: args.accountSize,
    riskPct: args.riskPct,
    entry: args.entry,
    stopLoss: args.sl,
  });
  // Keep the old floor-at-0.01 behavior for the share card's risk guide.
  if (r.lot == null && !r.belowMinimum) return null;
  return r.lot ?? 0.01;
}
