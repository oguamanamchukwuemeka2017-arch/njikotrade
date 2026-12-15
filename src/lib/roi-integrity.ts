/**
 * Pure Community ROI Integrity & Leaderboard Caveat helpers (C06).
 *
 * Strictly advisory and non-destructive:
 * - Never writes to `profiles` or `trades` or alters `outcome_provenance`.
 * - Does not enforce a hardcoded mandatory 1% clamp, 10% risk cap, or 10R cap;
 *   provides adjustable preview controls and honest malformed-setting caveats.
 */

export interface AdjustableRoiTrade {
  status: string;
  result_r: number | null;
  risk_reward_ratio: number | null;
  settlement_verified: boolean;
  closed_at: string | null;
}

export function isMalformedRiskPerTradePct(riskPct: number | null | undefined): boolean {
  if (riskPct === null || riskPct === undefined || !Number.isFinite(riskPct)) return false;
  return riskPct <= 0 || riskPct > 10;
}

export function isExtremeRoiValue(roi: number | null | undefined): boolean {
  if (roi === null || roi === undefined || !Number.isFinite(roi)) return false;
  return Math.abs(roi) >= 500;
}

export function getLeaderboardRoiCaveat(input: {
  roi: number | null | undefined;
  riskPerTradePct?: number | null;
}): { flagged: boolean; badge: string | null; reason: string | null } {
  const malformedRisk = isMalformedRiskPerTradePct(input.riskPerTradePct);
  const extremeRoi = isExtremeRoiValue(input.roi);
  if (!malformedRisk && !extremeRoi) {
    return { flagged: false, badge: null, reason: null };
  }
  if (malformedRisk) {
    return {
      flagged: true,
      badge: "Risk % review",
      reason: `Risk per trade (${input.riskPerTradePct}%) is outside the normal 0.1%–10% range and inflates compounded historical ROI.`,
    };
  }
  return {
    flagged: true,
    badge: "Anomalous ROI · review",
    reason:
      "Historical compounded ROI exceeds 500% (sensitive to legacy unverified settlements or unconstrained risk-per-trade settings).",
  };
}

export function previewAdjustableRoiCalculation(input: {
  trades: readonly AdjustableRoiTrade[];
  riskPerTradePct: number;
  maxRewardMultiple?: number | null;
  verifiedOnly?: boolean;
}): {
  roiPct: number;
  sampleCount: number;
} {
  const riskPct = Math.max(0.1, Math.min(25, Number(input.riskPerTradePct) || 1));
  const maxR =
    input.maxRewardMultiple && Number.isFinite(input.maxRewardMultiple) && input.maxRewardMultiple > 0
      ? input.maxRewardMultiple
      : null;

  const eligible = input.trades
    .filter((t) => {
      const st = (t.status || "").toUpperCase();
      if (st !== "WIN" && st !== "LOSS" && st !== "BE") return false;
      if (input.verifiedOnly && !t.settlement_verified) return false;
      return true;
    })
    .sort((a, b) => (a.closed_at ?? "").localeCompare(b.closed_at ?? ""));

  let equity = 100;
  for (const t of eligible) {
    const st = (t.status || "").toUpperCase();
    let r = 0;
    if (st === "WIN") {
      const rawR =
        typeof t.result_r === "number" && Number.isFinite(t.result_r)
          ? t.result_r
          : typeof t.risk_reward_ratio === "number" && Number.isFinite(t.risk_reward_ratio)
            ? t.risk_reward_ratio
            : 1;
      r = maxR ? Math.min(Math.max(rawR, 0), maxR) : Math.max(rawR, 0);
    } else if (st === "LOSS") {
      r = -1;
    }
    const factor = 1 + (r * riskPct) / 100;
    equity = Math.max(0, equity * factor);
  }

  return {
    roiPct: Math.round((equity - 100) * 100) / 100,
    sampleCount: eligible.length,
  };
}
