export const EXECUTION_STATES = ["OPEN", "IN_TRADE"] as const;
export type ExecutionState = (typeof EXECUTION_STATES)[number];

export const FINAL_USER_OUTCOMES = ["WIN", "LOSS", "BE", "VOID"] as const;
export type FinalUserOutcome = (typeof FINAL_USER_OUTCOMES)[number];

export const OUTCOME_REPORT_ACTIONS = ["OPEN", "IN_TRADE", "WIN", "LOSS", "BE", "VOID"] as const;
export type OutcomeReportAction = (typeof OUTCOME_REPORT_ACTIONS)[number];

export const OUTCOME_PROVENANCES = [
  "user_reported",
  "screenshot_verified",
  "admin_reviewed",
] as const;
export type OutcomeProvenance = (typeof OUTCOME_PROVENANCES)[number];

export const OUTCOME_TARGETS = ["TP1", "TP2", "TP3", "TARGET", "MANUAL"] as const;
export type OutcomeTarget = (typeof OUTCOME_TARGETS)[number];

export const OUTCOME_PLATFORMS = ["MT5", "MT4", "TRADINGVIEW", "OTHER"] as const;
export type OutcomePlatform = (typeof OUTCOME_PLATFORMS)[number];

export const DID_NOT_TAKE_NOTE = "Didn't take the trade";

export function isDidNotTakeOutcome(trade: {
  status?: string | null;
  user_outcome?: string | null;
  execution_state?: string | null;
  settlement_note?: string | null;
}): boolean {
  const statusUpper = String(trade.user_outcome ?? trade.status ?? "").trim().toUpperCase();
  if (statusUpper !== "VOID") return false;
  if (trade.execution_state === "IN_TRADE") return false;
  return /didn'?t take|did not take|not taken/i.test(String(trade.settlement_note ?? ""));
}

export const OUTCOME_PLATFORM_LABELS: Record<OutcomePlatform, string> = {
  MT5: "MetaTrader 5",
  MT4: "MetaTrader 4",
  TRADINGVIEW: "TradingView",
  OTHER: "Other",
};

export const OUTCOME_TARGET_OPTION_LABELS: Record<OutcomeTarget, string> = {
  TP1: "TP1 reached",
  TP2: "TP2 reached",
  TP3: "TP3 reached",
  TARGET: "Target reached",
  MANUAL: "Closed manually in profit",
};

export const OUTCOME_TARGET_BADGE_LABELS: Record<OutcomeTarget, string> = {
  TP1: "WIN — TP1",
  TP2: "WIN — TP2",
  TP3: "WIN — TP3",
  TARGET: "WIN — Target reached",
  MANUAL: "WIN — Manually closed",
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_PROOF_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(png|jpg|jpeg|webp)$/i;

export function isFinalUserOutcome(action: OutcomeReportAction): action is FinalUserOutcome {
  return (FINAL_USER_OUTCOMES as readonly string[]).includes(action);
}

export function normalizeOutcomeTarget(
  value: string | null | undefined,
): OutcomeTarget | null {
  if (!value) return null;
  const upper = value.trim().toUpperCase();
  return (OUTCOME_TARGETS as readonly string[]).includes(upper)
    ? (upper as OutcomeTarget)
    : null;
}

export function normalizeOutcomePlatform(
  value: string | null | undefined,
): OutcomePlatform | null {
  if (!value) return null;
  const upper = value.trim().toUpperCase();
  return (OUTCOME_PLATFORMS as readonly string[]).includes(upper)
    ? (upper as OutcomePlatform)
    : null;
}

function positiveNum(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v.trim()) : v;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
}

export type TradeTargetOption = {
  key: OutcomeTarget;
  label: string;
  price: number | null;
};

/**
 * Extracts only the take-profit targets that actually exist on the original stored
 * trade setup. Never invents missing targets (`TP3` is omitted unless recorded).
 */
export function getAvailableTradeTargets(trade: {
  tp1?: number | null;
  tp2?: number | null;
  tp3?: number | null;
  tp?: number | null;
  pending_tp?: number | null;
  scan_audit?: unknown;
}): {
  hasTp1: boolean;
  hasTp2: boolean;
  hasTp3: boolean;
  hasUnidentifiedTarget: boolean;
  targets: {
    tp1: number | null;
    tp2: number | null;
    tp3: number | null;
    legacyTarget: number | null;
  };
  options: TradeTargetOption[];
} {
  const audit =
    trade.scan_audit && typeof trade.scan_audit === "object"
      ? (trade.scan_audit as Record<string, unknown>)
      : null;

  const tp1 = positiveNum(trade.tp1 ?? audit?.tp1);
  const tp2 = positiveNum(trade.tp2 ?? audit?.tp2);
  const tp3 = positiveNum(trade.tp3 ?? audit?.tp3);
  const legacyTarget =
    tp1 === null && tp2 === null && tp3 === null
      ? positiveNum(trade.tp ?? trade.pending_tp)
      : null;

  const options: TradeTargetOption[] = [];
  if (tp1 !== null) {
    options.push({ key: "TP1", label: OUTCOME_TARGET_OPTION_LABELS.TP1, price: tp1 });
  }
  if (tp2 !== null) {
    options.push({ key: "TP2", label: OUTCOME_TARGET_OPTION_LABELS.TP2, price: tp2 });
  }
  if (tp3 !== null) {
    options.push({ key: "TP3", label: OUTCOME_TARGET_OPTION_LABELS.TP3, price: tp3 });
  }
  if (legacyTarget !== null) {
    options.push({ key: "TARGET", label: OUTCOME_TARGET_OPTION_LABELS.TARGET, price: legacyTarget });
  }
  options.push({ key: "MANUAL", label: OUTCOME_TARGET_OPTION_LABELS.MANUAL, price: null });

  return {
    hasTp1: tp1 !== null,
    hasTp2: tp2 !== null,
    hasTp3: tp3 !== null,
    hasUnidentifiedTarget: legacyTarget !== null,
    targets: { tp1, tp2, tp3, legacyTarget },
    options,
  };
}

/**
 * Validates that a proof screenshot object path belongs strictly to the exact
 * user and trade (`<userId>/proofs/<tradeId>/<filename>.<ext>`) with no traversal.
 */
export function isValidTradeProofObjectPath(
  userId: string,
  tradeId: string,
  proofPath: string | null | undefined,
): boolean {
  if (!proofPath) return false;
  const trimmed = proofPath.trim();
  if (!trimmed || trimmed.includes("..") || trimmed.includes("\\") || trimmed.startsWith("/")) {
    return false;
  }
  if (!UUID_RE.test(userId) || !UUID_RE.test(tradeId)) {
    return false;
  }
  const prefix = `${userId}/proofs/${tradeId}/`;
  if (!trimmed.startsWith(prefix)) return false;
  const filePart = trimmed.slice(prefix.length);
  return !filePart.includes("/") && SAFE_PROOF_FILE_RE.test(filePart);
}

/**
 * Validates the legacy `<userId>/<filename>.<ext>` path shape produced by `uploadChartImage`
 * for the existing screenshot-verified settlement flow.
 */
export function isValidLegacyUploadObjectPath(
  userId: string,
  proofPath: string | null | undefined,
): boolean {
  if (!proofPath) return false;
  const trimmed = proofPath.trim();
  if (!trimmed || trimmed.includes("..") || trimmed.includes("\\") || trimmed.startsWith("/")) {
    return false;
  }
  if (!UUID_RE.test(userId)) {
    return false;
  }
  const prefix = `${userId}/`;
  if (!trimmed.startsWith(prefix)) return false;
  const filePart = trimmed.slice(prefix.length);
  return !filePart.includes("/") && SAFE_PROOF_FILE_RE.test(filePart);
}

/**
 * Builds the canonical private object key scoped to one user and one trade.
 */
export function buildTradeProofObjectPath(
  userId: string,
  tradeId: string,
  fileName: string,
): string {
  const cleanUser = userId.trim();
  const cleanTrade = tradeId.trim();
  const cleanFile = fileName.trim();
  const candidate = `${cleanUser}/proofs/${cleanTrade}/${cleanFile}`;
  if (!isValidTradeProofObjectPath(cleanUser, cleanTrade, candidate)) {
    throw new Error("Invalid proof object path components");
  }
  return candidate;
}

/**
 * Mirrors SQL `public.is_trade_verified_for_stats` so client/server TypeScript and Postgres
 * apply identical verified-performance eligibility rules.
 */
export function isVerifiedPerformanceTrade(trade: {
  settled_at?: string | null;
  settlement_verified?: boolean | null;
  outcome_provenance?: string | null;
  verification_method?: string | null;
  status?: string | null;
}): boolean {
  if (!trade.settled_at) return false;
  if (!trade.status || !["WIN", "LOSS", "BE"].includes(trade.status)) return false;
  if (!trade.settlement_verified) return false;
  if (trade.outcome_provenance === "user_reported") return false;
  if (
    trade.verification_method === "self_reported" ||
    trade.verification_method === "user_reported"
  ) {
    return false;
  }
  return (
    trade.outcome_provenance === "screenshot_verified" ||
    trade.outcome_provenance === "admin_reviewed" ||
    trade.verification_method === "screenshot" ||
    trade.verification_method === "admin_review"
  );
}

export type TradeOutcomeBadgeKey =
  | "STILL_OPEN"
  | "IN_TRADE"
  | "WIN"
  | "LOSS"
  | "BE"
  | "VOID";

export type TradeOutcomeDisplay = {
  badgeKey: TradeOutcomeBadgeKey;
  badgeLabel: string;
  isFinal: boolean;
  executionState: ExecutionState;
  isUserReported: boolean;
  isVerified: boolean;
  didNotTake: boolean;
  isExecutedTrade: boolean;
  outcomeTarget: OutcomeTarget | null;
  outcomePlatform: OutcomePlatform | null;
};

const OUTCOME_BADGE_LABELS: Record<TradeOutcomeBadgeKey, string> = {
  STILL_OPEN: "STILL OPEN",
  IN_TRADE: "RUNNING",
  WIN: "WIN",
  LOSS: "LOSS",
  BE: "BREAK-EVEN",
  VOID: "VOID",
};

/**
 * Resolves the exact badge and provenance metadata for one individual trade/post.
 * Keeps `User-reported` outcomes visually distinct from `Verified` outcomes,
 * and surfaces structured WIN targets (e.g. `WIN — TP1`) when present.
 */
export function resolveTradeOutcomeDisplay(trade: {
  status?: string | null;
  execution_state?: string | null;
  user_outcome?: string | null;
  outcome_target?: string | null;
  outcome_platform?: string | null;
  outcome_provenance?: string | null;
  verification_method?: string | null;
  settled_at?: string | null;
  settlement_verified?: boolean | null;
  settlement_note?: string | null;
}): TradeOutcomeDisplay {
  const statusUpper = String(trade.status ?? "").toUpperCase();
  const userOutcomeUpper = String(trade.user_outcome ?? "").toUpperCase();
  const resolvedFinal = (FINAL_USER_OUTCOMES as readonly string[]).includes(userOutcomeUpper)
    ? (userOutcomeUpper as FinalUserOutcome)
    : (FINAL_USER_OUTCOMES as readonly string[]).includes(statusUpper)
      ? (statusUpper as FinalUserOutcome)
      : null;

  const isFinal = Boolean(trade.settled_at || resolvedFinal);
  if (isFinal && resolvedFinal) {
    const provenance = trade.outcome_provenance ?? null;
    const method = trade.verification_method ?? null;
    const isExplicitUserReported =
      provenance === "user_reported" ||
      method === "user_reported" ||
      method === "self_reported";
    const isVerified =
      !isExplicitUserReported &&
      Boolean(trade.settlement_verified) &&
      (provenance === "screenshot_verified" ||
        provenance === "admin_reviewed" ||
        method === "screenshot" ||
        method === "admin_review" ||
        resolvedFinal === "WIN");
    const isUserReported =
      !isVerified && (isExplicitUserReported || Boolean(trade.user_outcome));
    const outcomeTarget =
      resolvedFinal === "WIN" ? normalizeOutcomeTarget(trade.outcome_target) : null;
    const outcomePlatform = normalizeOutcomePlatform(trade.outcome_platform);
    const badgeLabel =
      resolvedFinal === "WIN" && outcomeTarget
        ? OUTCOME_TARGET_BADGE_LABELS[outcomeTarget]
        : OUTCOME_BADGE_LABELS[resolvedFinal];
    const didNotTake =
      resolvedFinal === "VOID" &&
      trade.execution_state !== "IN_TRADE" &&
      /didn'?t take|did not take|not taken/i.test(String(trade.settlement_note ?? ""));

    return {
      badgeKey: resolvedFinal,
      badgeLabel,
      isFinal: true,
      executionState: resolvedFinal === "VOID" && trade.execution_state !== "IN_TRADE" ? "OPEN" : "IN_TRADE",
      isUserReported,
      isVerified,
      didNotTake,
      isExecutedTrade: resolvedFinal !== "VOID" || trade.execution_state === "IN_TRADE",
      outcomeTarget,
      outcomePlatform,
    };
  }

  const executionState: ExecutionState =
    trade.execution_state === "IN_TRADE" ? "IN_TRADE" : "OPEN";
  const badgeKey: TradeOutcomeBadgeKey =
    executionState === "IN_TRADE" ? "IN_TRADE" : "STILL_OPEN";

  return {
    badgeKey,
    badgeLabel: OUTCOME_BADGE_LABELS[badgeKey],
    isFinal: false,
    executionState,
    isUserReported: false,
    isVerified: false,
    didNotTake: false,
    isExecutedTrade: executionState === "IN_TRADE",
    outcomeTarget: null,
    outcomePlatform: null,
  };
}
