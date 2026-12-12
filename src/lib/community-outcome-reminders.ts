/**
 * Pure schedule, eligibility, copy, and destination helpers for Phase 7D
 * Community Outcome Reminders. Kept free of database or network side effects.
 */

export type CommunityOutcomeReminderStage =
  | "initial_open"
  | "still_running"
  | "in_trade"
  | "follow_up";

export type CommunityOutcomeReminderStatus =
  | "pending"
  | "processing"
  | "sent"
  | "cancelled"
  | "failed";

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
export const MAX_AUTO_COMMUNITY_CYCLES = 4;
export const MAX_TOTAL_COMMUNITY_CYCLES = 6;
export const MAX_FOLLOW_UP_GAP_MS = 72 * HOUR_MS;

const TERMINAL_TRADE_STATUSES = new Set([
  "WIN",
  "LOSS",
  "BE",
  "VOID",
  "CANCELLED",
  "CLOSED",
  "EXPIRED",
]);

const NON_ACTIONABLE_BIAS = new Set(["WAIT", "NO_TRADE", "CONDITIONAL"]);

export type CommunityOutcomeCadence = {
  bucket: "scalp" | "single" | "swing" | "position";
  initialDelayMs: number;
  followUpDelayMs: number;
  maxTradeAgeMs: number;
};

export function communityOutcomePostUrl(tradeId: string): string {
  return `/?trade=${encodeURIComponent(tradeId)}#trade-${encodeURIComponent(tradeId)}`;
}

export function computeCommunityOutcomeCadence(
  tradeType: string | null | undefined,
  timeframe: string | null | undefined,
): CommunityOutcomeCadence {
  const tt = String(tradeType ?? "").trim().toLowerCase();
  const tf = String(timeframe ?? "").trim().toLowerCase();

  if (tt === "scalp") {
    return { bucket: "scalp", initialDelayMs: 2 * HOUR_MS, followUpDelayMs: 4 * HOUR_MS, maxTradeAgeMs: 14 * DAY_MS };
  }
  if (tt === "swing") {
    return { bucket: "swing", initialDelayMs: 12 * HOUR_MS, followUpDelayMs: 24 * HOUR_MS, maxTradeAgeMs: 30 * DAY_MS };
  }
  if (tt === "position") {
    return { bucket: "position", initialDelayMs: 24 * HOUR_MS, followUpDelayMs: 48 * HOUR_MS, maxTradeAgeMs: 30 * DAY_MS };
  }

  if (/^(1|3|5|15|30)m$/.test(tf)) {
    return { bucket: "scalp", initialDelayMs: 2 * HOUR_MS, followUpDelayMs: 4 * HOUR_MS, maxTradeAgeMs: 14 * DAY_MS };
  }
  if (/^(4h|6h|8h|12h|1d|d1)$/.test(tf)) {
    return { bucket: "swing", initialDelayMs: 12 * HOUR_MS, followUpDelayMs: 24 * HOUR_MS, maxTradeAgeMs: 30 * DAY_MS };
  }
  if (/^(1w|w1|1mth|1mo|mn)$/.test(tf)) {
    return { bucket: "position", initialDelayMs: 24 * HOUR_MS, followUpDelayMs: 48 * HOUR_MS, maxTradeAgeMs: 30 * DAY_MS };
  }

  return { bucket: "single", initialDelayMs: 4 * HOUR_MS, followUpDelayMs: 8 * HOUR_MS, maxTradeAgeMs: 14 * DAY_MS };
}

/**
 * Computes the next automated follow-up timestamp using exponential backoff
 * starting from `cycle = 1 -> 2` (`1x`, `2x`, `4x` followUpDelay, capped at 72h).
 */
export function computeNextFollowUpIso(
  tradeType: string | null | undefined,
  timeframe: string | null | undefined,
  deliveredCycleNumber: number,
  nowMs: number,
): string {
  const cadence = computeCommunityOutcomeCadence(tradeType, timeframe);
  const exponent = Math.max(0, deliveredCycleNumber - 1);
  const gapMs = Math.min(cadence.followUpDelayMs * 2 ** exponent, MAX_FOLLOW_UP_GAP_MS);
  return new Date(nowMs + gapMs).toISOString();
}

export type CommunityTradeEligibilityInput = {
  id: string;
  user_id: string;
  shared: boolean;
  unpublished_at: string | null;
  pair: string;
  trade_type: string | null;
  timeframe: string | null;
  status: string | null;
  execution_state: string | null;
  user_outcome: string | null;
  settled_at: string | null;
  invalidation_triggered: boolean | null;
  trade_bias: string | null;
  created_at: string;
};

export type CommunityEligibilityCheck =
  | { eligible: true }
  | { eligible: false; reason: string };

export function evaluateCommunityOutcomeEligibility(
  trade: CommunityTradeEligibilityInput | undefined | null,
  expectedUserId: string,
  creatorPrefsEnabled: boolean | null | undefined,
  nowMs: number,
): CommunityEligibilityCheck {
  if (!trade) return { eligible: false, reason: "trade_missing" };
  if (trade.user_id !== expectedUserId) return { eligible: false, reason: "owner_mismatch" };
  if (!trade.shared || trade.unpublished_at != null) {
    return { eligible: false, reason: "unpublished" };
  }
  if (trade.user_outcome != null || trade.settled_at != null) {
    return { eligible: false, reason: "outcome_finalized" };
  }
  const status = String(trade.status ?? "").trim().toUpperCase();
  if (TERMINAL_TRADE_STATUSES.has(status)) {
    return { eligible: false, reason: "trade_closed" };
  }
  if (trade.invalidation_triggered === true) {
    return { eligible: false, reason: "setup_invalidated" };
  }
  const bias = String(trade.trade_bias ?? "").trim().toUpperCase();
  if (NON_ACTIONABLE_BIAS.has(bias)) {
    return { eligible: false, reason: "not_actionable" };
  }
  const cadence = computeCommunityOutcomeCadence(trade.trade_type, trade.timeframe);
  const createdMs = Date.parse(trade.created_at);
  if (Number.isFinite(createdMs) && nowMs - createdMs > cadence.maxTradeAgeMs) {
    return { eligible: false, reason: "trade_expired" };
  }
  if (creatorPrefsEnabled === false) {
    return { eligible: false, reason: "notifications_disabled" };
  }
  return { eligible: true };
}

export function buildCommunityOutcomeNotificationCopy(args: {
  tradeId: string;
  pair: string;
  stage: CommunityOutcomeReminderStage;
  cycleNumber: number;
  executionState?: string | null;
}): {
  title: string;
  body: string;
  url: string;
  tag: string;
  type: "community_outcome_reminder";
} {
  const pair = String(args.pair || "trade").trim() || "trade";
  const url = communityOutcomePostUrl(args.tradeId);
  const tag = `community-outcome-${args.tradeId}-c${args.cycleNumber}`;
  const exec = String(args.executionState ?? "").trim().toUpperCase();

  if (args.stage === "in_trade" || (args.stage === "follow_up" && exec === "IN_TRADE")) {
    return {
      type: "community_outcome_reminder",
      title: `Update your ${pair} trade outcome`,
      body: "Open your Community post to report WIN, LOSS, Break-even, or Void when ready.",
      url,
      tag,
    };
  }

  if (args.stage === "still_running") {
    return {
      type: "community_outcome_reminder",
      title: `How is your ${pair} setup going?`,
      body: "Tap to open your post and update whether it is in trade or report the final outcome.",
      url,
      tag,
    };
  }

  if (args.stage === "follow_up") {
    return {
      type: "community_outcome_reminder",
      title: `How did your ${pair} trade turn out?`,
      body: "Open your post to update the outcome and stop further reminders.",
      url,
      tag,
    };
  }

  return {
    type: "community_outcome_reminder",
    title: `How did your ${pair} trade turn out?`,
    body: "Tap to open your Community post and update its status or final outcome.",
    url,
    tag,
  };
}
