import { computeCommunityOutcomeCadence } from "@/lib/community-outcome-reminders";
import { resolveTradeOutcomeDisplay } from "@/lib/trade-outcomes";

export type AccountabilityBadgeTier =
  | "active_reporter"
  | "accountable_trader"
  | "consistent_reporter"
  | "elite_accountability";

export type AccountabilityBadge = {
  tier: AccountabilityBadgeTier;
  label: string;
  minEligibleSetups: number;
  minReportingPct: number;
};

export const ACCOUNTABILITY_BADGE_TIERS: readonly AccountabilityBadge[] = [
  {
    tier: "elite_accountability",
    label: "Elite Accountability",
    minEligibleSetups: 50,
    minReportingPct: 95,
  },
  {
    tier: "consistent_reporter",
    label: "Consistent Reporter",
    minEligibleSetups: 20,
    minReportingPct: 90,
  },
  {
    tier: "accountable_trader",
    label: "Accountable Trader",
    minEligibleSetups: 10,
    minReportingPct: 80,
  },
  {
    tier: "active_reporter",
    label: "Active Reporter",
    minEligibleSetups: 5,
    minReportingPct: 60,
  },
] as const;

export const ACCOUNTABILITY_BADGE_DISCLAIMER =
  "Accountability badges measure reporting consistency on eligible shared setups — not trading skill, profitability, or verified broker performance.";

const NON_ACTIONABLE_BIAS = new Set(["WAIT", "NO_TRADE", "CONDITIONAL"]);
const DUPLICATE_BURST_WINDOW_MS = 5 * 60_000;

export type AccountabilityTradeInput = {
  id: string;
  user_id?: string | null;
  pair?: string | null;
  timeframe?: string | null;
  direction?: string | null;
  trade_bias?: string | null;
  trade_type?: string | null;
  shared?: boolean | null;
  unpublished_at?: string | null;
  entry?: number | null;
  sl?: number | null;
  tp?: number | null;
  tp1?: number | null;
  pending_entry?: number | null;
  pending_sl?: number | null;
  pending_tp?: number | null;
  status?: string | null;
  execution_state?: string | null;
  user_outcome?: string | null;
  outcome_provenance?: string | null;
  verification_method?: string | null;
  settled_at?: string | null;
  settlement_verified?: boolean | null;
  settlement_note?: string | null;
  created_at: string;
};

export type TraderAccountabilitySummary = {
  generatedSetupsCount: number;
  eligibleSetupsCount: number;
  reportedTerminalCount: number;
  unreportedEligibleCount: number;
  runningTradesCount: number;
  staleRunningCount: number;
  notYetDueCount: number;
  nonActionableExcludedCount: number;
  duplicateSpamExcludedCount: number;
  executedTradesCount: number;
  skippedSetupsCount: number;
  userReportedOutcomesCount: number;
  verifiedOutcomesCount: number;
  reportingPct: number | null;
  badge: AccountabilityBadge | null;
  nextBadge: AccountabilityBadge | null;
};

function hasPositiveOrFiniteLevel(v: number | null | undefined): boolean {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

/**
 * Determines whether a shared setup carries actionable trade parameters rather than
 * a WAIT / CONDITIONAL / NO_TRADE observation.
 */
export function isActionableAccountabilitySetup(trade: AccountabilityTradeInput): boolean {
  const biasUpper = String(trade.trade_bias ?? "").trim().toUpperCase();
  const statusUpper = String(trade.status ?? "").trim().toUpperCase();
  if (NON_ACTIONABLE_BIAS.has(biasUpper) || NON_ACTIONABLE_BIAS.has(statusUpper)) {
    return false;
  }
  const hasDirect =
    hasPositiveOrFiniteLevel(trade.entry) &&
    hasPositiveOrFiniteLevel(trade.sl) &&
    (hasPositiveOrFiniteLevel(trade.tp) || hasPositiveOrFiniteLevel(trade.tp1));
  const hasPending =
    hasPositiveOrFiniteLevel(trade.pending_entry) &&
    hasPositiveOrFiniteLevel(trade.pending_sl) &&
    (hasPositiveOrFiniteLevel(trade.pending_tp) ||
      hasPositiveOrFiniteLevel(trade.tp1) ||
      hasPositiveOrFiniteLevel(trade.tp));
  return hasDirect || hasPending;
}

function setupFingerprint(trade: AccountabilityTradeInput): string {
  const entry = trade.entry ?? trade.pending_entry ?? "";
  const sl = trade.sl ?? trade.pending_sl ?? "";
  const tp = trade.tp ?? trade.tp1 ?? trade.pending_tp ?? "";
  return [
    String(trade.pair ?? "").trim().toUpperCase(),
    String(trade.timeframe ?? "").trim().toUpperCase(),
    String(trade.direction ?? "").trim().toUpperCase(),
    String(entry),
    String(sl),
    String(tp),
  ].join("|");
}

/**
 * Computes the highest earned accountability badge using reporting consistency,
 * minimum eligible sample sizes, and anti-gaming guards:
 * requires >= 1 executed/settled trade so pure "Didn't take" setup spam cannot
 * fabricate an accountability badge without any real trade reporting.
 */
export function resolveAccountabilityBadge(summary: {
  eligibleSetupsCount: number;
  reportingPct: number | null;
  executedTradesCount: number;
}): AccountabilityBadge | null {
  if (summary.reportingPct === null || summary.executedTradesCount < 1) {
    return null;
  }
  for (const tier of ACCOUNTABILITY_BADGE_TIERS) {
    if (
      summary.eligibleSetupsCount >= tier.minEligibleSetups &&
      summary.reportingPct >= tier.minReportingPct
    ) {
      return tier;
    }
  }
  return null;
}

function resolveNextAccountabilityBadge(
  earned: AccountabilityBadge | null,
): AccountabilityBadge | null {
  if (!earned) {
    return ACCOUNTABILITY_BADGE_TIERS[ACCOUNTABILITY_BADGE_TIERS.length - 1];
  }
  const idx = ACCOUNTABILITY_BADGE_TIERS.findIndex((b) => b.tier === earned.tier);
  if (idx <= 0) return null;
  return ACCOUNTABILITY_BADGE_TIERS[idx - 1];
}

/**
 * Pure CE-04 accountability calculator.
 * - Counts both active shared posts (`shared === true`) and previously published
 *   unpublished posts (`unpublished_at != null`) so unpublishing overdue setups cannot
 *   hide missing outcomes.
 * - Excludes purely private scans (`shared !== true && unpublished_at == null`).
 * - Excludes non-actionable scans and not-yet-due open setups from the denominator.
 * - Tracks active user-reported running trades without penalizing them (within the
 *   timeframe-based trading window `maxTradeAgeMs`; stale abandoned `IN_TRADE` setups
 *   beyond `maxTradeAgeMs` enter unreported eligible setups to prevent hiding).
 * - Deduplicates repeated trade IDs and rapid-fire identical 5-minute duplicate bursts.
 */
export function computeTraderAccountability(
  trades: readonly AccountabilityTradeInput[],
  nowMs = Date.now(),
): TraderAccountabilitySummary {
  const seenIds = new Set<string>();
  const sorted = [...trades]
    .filter((t) => {
      if (!t.id || seenIds.has(t.id)) return false;
      seenIds.add(t.id);
      return Boolean(t.shared) || t.unpublished_at != null;
    })
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));

  let generatedSetupsCount = 0;
  let reportedTerminalCount = 0;
  let unreportedEligibleCount = 0;
  let runningTradesCount = 0;
  let staleRunningCount = 0;
  let notYetDueCount = 0;
  let nonActionableExcludedCount = 0;
  let duplicateSpamExcludedCount = 0;
  let executedTradesCount = 0;
  let skippedSetupsCount = 0;
  let userReportedOutcomesCount = 0;
  let verifiedOutcomesCount = 0;

  const lastReportedByFingerprint = new Map<string, number>();

  for (const trade of sorted) {
    if (!isActionableAccountabilitySetup(trade)) {
      nonActionableExcludedCount += 1;
      continue;
    }

    const createdMs = Date.parse(trade.created_at);
    const display = resolveTradeOutcomeDisplay(trade);
    const fp = setupFingerprint(trade);

    // Only collapse rapid-fire duplicate *reported* setups within 5 minutes so badge farming
    // cannot inflate terminal outcomes; never suppress open/unreported setups (which could hide
    // missing outcomes or artificially increase reporting percentages).
    if (display.isFinal) {
      const prevReportedMs = lastReportedByFingerprint.get(fp);
      if (
        prevReportedMs !== undefined &&
        Number.isFinite(createdMs) &&
        createdMs - prevReportedMs <= DUPLICATE_BURST_WINDOW_MS
      ) {
        duplicateSpamExcludedCount += 1;
        continue;
      }
      if (Number.isFinite(createdMs)) {
        lastReportedByFingerprint.set(fp, createdMs);
      }
    }

    generatedSetupsCount += 1;
    const cadence = computeCommunityOutcomeCadence(trade.trade_type, trade.timeframe);

    if (display.isFinal) {
      reportedTerminalCount += 1;
      if (display.didNotTake) {
        skippedSetupsCount += 1;
      } else {
        executedTradesCount += 1;
        if (display.isVerified) {
          verifiedOutcomesCount += 1;
        } else {
          userReportedOutcomesCount += 1;
        }
      }
      continue;
    }

    if (display.executionState === "IN_TRADE") {
      if (Number.isFinite(createdMs) && nowMs - createdMs > cadence.maxTradeAgeMs) {
        unreportedEligibleCount += 1;
        staleRunningCount += 1;
      } else {
        runningTradesCount += 1;
      }
      continue;
    }

    if (!Number.isFinite(createdMs) || nowMs < createdMs + cadence.initialDelayMs) {
      notYetDueCount += 1;
      continue;
    }

    unreportedEligibleCount += 1;
  }

  const eligibleSetupsCount = reportedTerminalCount + unreportedEligibleCount;
  const reportingPct =
    eligibleSetupsCount > 0
      ? Math.round((reportedTerminalCount / eligibleSetupsCount) * 1000) / 10
      : null;

  const badge = resolveAccountabilityBadge({
    eligibleSetupsCount,
    reportingPct,
    executedTradesCount,
  });

  return {
    generatedSetupsCount,
    eligibleSetupsCount,
    reportedTerminalCount,
    unreportedEligibleCount,
    runningTradesCount,
    staleRunningCount,
    notYetDueCount,
    nonActionableExcludedCount,
    duplicateSpamExcludedCount,
    executedTradesCount,
    skippedSetupsCount,
    userReportedOutcomesCount,
    verifiedOutcomesCount,
    reportingPct,
    badge,
    nextBadge: resolveNextAccountabilityBadge(badge),
  };
}
