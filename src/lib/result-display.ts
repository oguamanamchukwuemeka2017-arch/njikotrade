import { isActionableBias, isCryptoSymbol, normalizePair, pipSize } from "@/lib/scan-shared";
import { formatWat, pendingValidMinutes, pendingValidUntil } from "@/lib/scan-timers";

/** Presentation-only guards; never mutate scan data or sizing inputs. */

const PLACEHOLDER_TEXT_RE = /^(null|none|undefined|nan|n\/a|nil|—|-)$/i;

/** Returns trimmed text or null when the value is empty or a placeholder literal. */
export function cleanResultString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || PLACEHOLDER_TEXT_RE.test(text)) return null;
  return text;
}

export function hasResultValue(value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === "number") return Number.isFinite(value) && value !== 0;
  if (typeof value === "string") {
    const text = value.trim();
    return !!text && !/^(null|undefined|nan|—)$/i.test(text) && !(Number.isFinite(Number(text)) && Number(text) === 0);
  }
  return false;
}

export function resultValue(value: unknown): string {
  return hasResultValue(value) ? String(value).trim() : "—";
}

export function resultNumber(value: unknown): number | null {
  if (!hasResultValue(value) || !["number", "string"].includes(typeof value)) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Parses numeric or "1:x" risk:reward strings into a positive reward multiple. */
export function parseRewardRatio(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || /^(null|undefined|nan|—|-|n\/a)$/i.test(text)) return null;
  const ratioMatch = text.match(/^1\s*:\s*([0-9]+(?:\.[0-9]+)?)$/);
  const parsed = ratioMatch ? Number(ratioMatch[1]) : (/^[0-9]+(?:\.[0-9]+)?$/.test(text) ? Number(text) : NaN);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function resultRewardRatio(value: unknown): string {
  const parsed = parseRewardRatio(value);
  return parsed != null ? `1:${parsed.toFixed(2)}` : "—";
}

export function showPendingResult(verdict: unknown): boolean {
  return !/^(WAIT|CONDITIONAL)$/i.test(String(verdict ?? "").trim());
}

const finitePositive = (value: unknown): number | null => {
  const n = typeof value === "string" ? Number(value.replace(/[^0-9.\-]/g, "")) : value;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * Returns true when a scan verdict explicitly withholds execution (WAIT,
 * CONDITIONAL, Neutral, Weak Lean without a concrete pending order, or a
 * safety-downgraded result).
 */
export function isNonActionableScanResult(data: Record<string, any> | null | undefined): boolean {
  if (!data || typeof data !== "object") return true;
  if (typeof data.invalidation_reason === "string" && data.invalidation_reason.startsWith("Safety check:")) {
    return true;
  }
  const bias = String(data.trade_bias ?? "").trim();
  if (!bias) return false;
  if (!showPendingResult(bias)) return true;
  if (/^(?:neutral\b|no trade\b)/i.test(bias)) return true;
  const hasPendingOrder = /^(BUY|SELL)\s+(LIMIT|STOP)$/i.test(
    String(data.pending_order_type ?? data.pending_order?.order_type ?? data.pending_order?.type ?? data.entry_order_type ?? "").trim(),
  );
  if (!isActionableBias(bias) && !hasPendingOrder && !/pending/i.test(bias)) return true;
  return false;
}

/**
 * Derives reward:risk from pending order levels only when the setup is
 * actionable and trigger/SL/TP satisfy directional geometry.
 */
export function derivePendingRewardRatio(data: Record<string, any> | null | undefined): number | null {
  if (!data || isNonActionableScanResult(data)) return null;
  const orderType = String(
    data.pending_order_type ?? data.pending_order?.order_type ?? data.pending_order?.type ?? data.entry_order_type ?? "",
  ).trim().toUpperCase();
  const isPending = /^(BUY|SELL)\s+(LIMIT|STOP)$/.test(orderType) || /PENDING/i.test(String(data.trade_bias ?? ""));
  if (!isPending) return null;

  const pe = finitePositive(data.pending_entry ?? data.pending_order?.entry ?? data.pending_order?.trigger_price);
  const psl = finitePositive(data.pending_stop_loss ?? data.pending_order?.stop_loss);
  const ptp = finitePositive(
    data.pending_take_profit ?? data.pending_order?.take_profit ?? data.pending_order?.tp2 ?? data.pending_order?.tp1,
  );
  if (pe === null || psl === null || ptp === null) return null;

  const sideHint = `${orderType} ${String(data.trade_bias ?? "")}`.toUpperCase();
  const isSell = /SELL|SHORT|BEAR/.test(sideHint);
  const isBuy = /BUY|LONG|BULL/.test(sideHint);

  let risk = 0;
  let reward = 0;
  if (isSell && !isBuy) {
    if (!(psl > pe && pe > ptp)) return null;
    risk = psl - pe;
    reward = pe - ptp;
  } else if (isBuy && !isSell) {
    if (!(psl < pe && pe < ptp)) return null;
    risk = pe - psl;
    reward = ptp - pe;
  } else {
    if (!((ptp - pe) * (pe - psl) > 0)) return null;
    risk = Math.abs(pe - psl);
    reward = Math.abs(ptp - pe);
  }
  if (risk <= 0 || reward <= 0) return null;
  return Number((reward / risk).toFixed(2));
}

/** Resolves the displayable R:R across flat, nested execution, and valid pending levels. */
export function resolveDisplayRewardRatio(data: Record<string, any> | null | undefined): number | null {
  if (!data || isNonActionableScanResult(data)) return null;
  return (
    parseRewardRatio(data.risk_reward_ratio) ??
    parseRewardRatio(data.risk_to_reward) ??
    parseRewardRatio(data.execution?.risk_to_reward) ??
    parseRewardRatio(data.execution?.risk_reward_ratio) ??
    parseRewardRatio(data.pending_order?.risk_to_reward) ??
    derivePendingRewardRatio(data)
  );
}

/** Returns valid assessment text when supplied, otherwise null so UI hides the card. */
export function resolveRiskAssessmentText(value: unknown): string | null {
  if (typeof value !== "string" || !hasResultValue(value)) return null;
  const trimmed = value.trim();
  return /^(-|n\/a)$/i.test(trimmed) ? null : trimmed;
}

const INTERNAL_SAFETY_MARKER_RE =
  /^Safety check:|\b(?:entry|SL|TP[123])=null\b|\b(?:risk|reward|zone)=[0-9.\-]|\bworst\s+fill=|\bstop\s+distance=|prices\s+missing\/invalid:|^\s*(?:SELL|BUY)\s+geometry:|\bR:R=[0-9.]+\s*\(/i;

/**
 * Presentation-only sanitizer that replaces internal safety diagnostics (such
 * as `entry=null`, `SL=null`, `TP2=null`) with plain-language user explanations
 * while leaving genuine non-technical market explanations untouched.
 */
export function sanitizeSafetyUserMessage(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!INTERNAL_SAFETY_MARKER_RE.test(trimmed)) return trimmed;

  if (/prices\s+missing\/invalid/i.test(trimmed)) {
    return "Entry, stop loss, and target levels were incomplete, so no active order was issued. Wait for a confirmed setup.";
  }
  if (/geometry:/i.test(trimmed)) {
    return "Proposed entry, stop loss, and target levels did not align directionally, so no active order was issued.";
  }
  if (/stop\s+distance=/i.test(trimmed)) {
    const minMatch = trimmed.match(/minimum=([0-9.]+)\s*points?/i);
    return minMatch
      ? `Stop distance was tighter than the required ${minMatch[1]}-point minimum, so no active order was issued.`
      : "Stop distance was tighter than the required minimum, so no active order was issued.";
  }
  if (/\bR:R=/i.test(trimmed)) {
    const rrMatch = trimmed.match(/minimum=([0-9.]+)/i);
    return rrMatch
      ? `Reward-to-risk ratio fell below the required 1:${rrMatch[1]} minimum, so no active order was issued.`
      : "Reward-to-risk ratio fell below the required minimum, so no active order was issued.";
  }
  return "Setup did not meet automated risk-safety requirements, so no active order was issued.";
}

/** Uses valid confidence_pct when present so the score ring never contradicts confidence. */
export function resolveDisplayScore(
  data: { score?: unknown; confidence_pct?: unknown } | null | undefined,
): number {
  const confRaw = data?.confidence_pct;
  if (
    confRaw != null &&
    !(typeof confRaw === "string" && confRaw.trim() === "")
  ) {
    const conf = Number(confRaw);
    if (Number.isFinite(conf)) {
      return Math.max(0, Math.min(100, Math.round(conf)));
    }
  }
  const rawScore = Number(data?.score ?? 0);
  if (Number.isFinite(rawScore)) {
    return Math.max(0, Math.min(100, Math.round(rawScore)));
  }
  return 0;
}

const REMOVE_PLATFORM_LINES_CLAUSE_RE =
  /(?:,\s*)?(?:or\s+)?(?:hide|remove)\s+(?:the\s+)?platform(?:\s+position)?\s+lines\s+and\s+re-?scan(?:\s*,)?/gi;

/**
 * Presentation-only cleaner removing obsolete instructions telling customers to
 * hide/remove platform position lines and rescan while preserving open-position awareness.
 */
export function sanitizeAdvisoryCopy(value: unknown): string | null {
  const raw = cleanResultString(value);
  if (!raw) return null;
  let cleaned = raw.replace(REMOVE_PLATFORM_LINES_CLAUSE_RE, (match) => {
    const trimmed = match.trim();
    return trimmed.startsWith(",") && trimmed.endsWith(",") ? "," : " ";
  });
  cleaned = cleaned
    .replace(/\s+,/g, ",")
    .replace(/,\s*,+/g, ",")
    .replace(/\s+\./g, ".")
    .replace(/,\s*\./g, ".")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || null;
}

const VALID_UNTIL_CLAUSE_RE =
  /\bValid until\s+[^()\n.]+?\((\d+(?:\.\d+)?)\s*(?:min|mins|minute|minutes|hr|hrs|hour|hours)\)/gi;
const DURATION_EXPIRY_CLAUSE_RE =
  /\b(valid for|expires in|cancel(?:s|led)? after)\s+(\d+(?:\.\d+)?)\s*(min|mins|minute|minutes|hr|hrs|hour|hours)\b/gi;

function toMinutes(numStr: string, unit: string): number | null {
  const n = Number(numStr);
  if (!Number.isFinite(n) || n <= 0) return null;
  return /^h/i.test(unit) ? Math.round(n * 60) : Math.round(n);
}

/**
 * Reconciles AI-generated pending-order expiry wording against the authoritative
 * timer rules in `scan-timers.ts` without modifying dynamic check-back timing.
 */
export function reconcilePendingExpiryCopy(
  value: unknown,
  opts: {
    timeframe?: string | null;
    orderType?: string | null;
    scannedAt?: string | number | Date | null;
    validUntil?: Date | null;
  },
): string | null {
  const raw = cleanResultString(value);
  if (!raw) return null;
  const authMinutes = pendingValidMinutes({
    timeframe: opts.timeframe,
    orderType: opts.orderType,
  });
  if (authMinutes == null) return raw;

  const resolvedUntil =
    opts.validUntil ??
    (opts.scannedAt
      ? pendingValidUntil({
          scannedAt: opts.scannedAt,
          timeframe: opts.timeframe,
          orderType: opts.orderType,
        })
      : null);
  const authWat = resolvedUntil ? formatWat(resolvedUntil) : null;

  let out = raw.replace(VALID_UNTIL_CLAUSE_RE, (full, minsText: string) => {
    const claimed = Number(minsText);
    if (Number.isFinite(claimed) && Math.round(claimed) === authMinutes) {
      return authWat ? `Valid until ${authWat} WAT (${authMinutes} minutes)` : full;
    }
    if (authWat) return `Valid until ${authWat} WAT (${authMinutes} minutes)`;
    return full.replace(/\([^)]*\)/, `(${authMinutes} minutes)`);
  });

  out = out.replace(
    DURATION_EXPIRY_CLAUSE_RE,
    (full, verb: string, numStr: string, unit: string) => {
      const claimedMin = toMinutes(numStr, unit);
      if (claimedMin != null && claimedMin === authMinutes) return full;
      return `${verb} ${authMinutes} minutes`;
    },
  );

  return out.trim() || null;
}

export type ActualStopDistanceInfo = {
  /** Primary numeric distance formatted in the instrument's standard presentation unit. */
  distance: number;
  /** Raw price difference |entry - stop_loss| in quote price units. */
  priceDistance: number;
  unit: "price points" | "price point" | "pips" | "pip";
  label: string;
};

function roundClean(value: number, dp: number): number {
  const factor = 10 ** dp;
  return Math.round(value * factor) / factor;
}

/**
 * Computes actual entry-to-stop distance and customer-facing unit cleanly
 * without modifying server risk math or stop-floor configuration.
 */
export function resolveActualStopDistance(args: {
  pair?: string | null;
  entry?: unknown;
  stopLoss?: unknown;
  entryZoneLow?: unknown;
  entryZoneHigh?: unknown;
  pendingType?: string | null;
  pendingEntry?: unknown;
  pendingStopLoss?: unknown;
}): ActualStopDistanceInfo | null {
  const usePending = Boolean(args.pendingType);
  const pendEntry = resultNumber(args.pendingEntry);
  const pendSl = resultNumber(args.pendingStopLoss);
  const zLow = resultNumber(args.entryZoneLow);
  const zHigh = resultNumber(args.entryZoneHigh);
  const liveEntry =
    resultNumber(args.entry) ??
    (zLow != null && zHigh != null ? (zLow + zHigh) / 2 : null);
  const liveSl = resultNumber(args.stopLoss);

  const entryPrice = usePending && pendEntry != null && pendSl != null ? pendEntry : liveEntry;
  const stopPrice = usePending && pendEntry != null && pendSl != null ? pendSl : liveSl;

  if (entryPrice == null || stopPrice == null) return null;
  const priceDistance = roundClean(Math.abs(entryPrice - stopPrice), 5);
  if (!Number.isFinite(priceDistance) || priceDistance <= 0) return null;

  const p = normalizePair(args.pair ?? "");
  const isFxPipPair =
    /^[A-Z]{6}$/.test(p) &&
    !p.startsWith("XAU") &&
    !p.startsWith("XAG") &&
    !isCryptoSymbol(p) &&
    entryPrice < 500;

  if (isFxPipPair) {
    const step = pipSize(p, entryPrice);
    const pips = roundClean(priceDistance / step, 1);
    const unit = pips === 1 ? "pip" : "pips";
    return { distance: pips, priceDistance, unit, label: `${pips} ${unit}` };
  }

  const pts = roundClean(priceDistance, 2);
  const unit = pts === 1 ? "price point" : "price points";
  return { distance: pts, priceDistance, unit, label: `${pts} ${unit}` };
}

const FLOOR_PAREN_RE =
  /\(\s*(\d+(?:\.\d+)?)\s*(?:points|point|pts|pt|pips|pip)?\s*(?:[A-Z]\d+\s*)?floor\s*\)/gi;
const FLOOR_PROSE_RE =
  /(?:(?:stop(?:\s+loss)?|sl)\s+)?(?:placed\s+)?(?:beyond|above|at|meets|adjusted\s+to)\s+(?:the\s+)?(?:(?:[A-Z]\d+|\d+[mMhHdD])\s+)?(?:stop(?:\s+loss)?\s+)?floor(?:\s+of)?\s+(\d+(?:\.\d+)?)\s*(points|point|pts|pt|pips|pip)?|(?:beyond|at|adjusted\s+to)\s+(\d+(?:\.\d+)?)\s*(?:-?\s*(points|point|pts|pt|pips|pip))?\s*(?:(?:[A-Z]\d+|\d+[mMhHdD])\s+)?floor/gi;

/**
 * Prevents misleading AI claims that a stop meets/exceeds a larger timeframe
 * floor (e.g., "25.0 floor") when actual entry-to-SL distance is smaller.
 */
export function sanitizeMisleadingStopFloorCopy(
  value: unknown,
  stopInfo: ActualStopDistanceInfo | null,
): string | null {
  const raw = cleanResultString(value);
  if (!raw || !stopInfo) return raw;

  const isBelowClaimed = (claimedText: string, claimedUnit?: string) => {
    const claimed = Number(claimedText);
    if (!Number.isFinite(claimed) || claimed <= 0) return false;
    const compareActual =
      claimedUnit && /^pip/i.test(claimedUnit) && stopInfo.unit.startsWith("pip")
        ? stopInfo.distance
        : stopInfo.priceDistance;
    return compareActual + 1e-6 < claimed;
  };

  let out = raw.replace(FLOOR_PAREN_RE, (full, numText: string) => {
    const unitMatch = full.match(/pips?/i);
    if (!isBelowClaimed(numText, unitMatch ? "pips" : "points")) return full;
    return `(${stopInfo.label} stop)`;
  });

  out = out.replace(
    FLOOR_PROSE_RE,
    (full, n1?: string, u1?: string, n2?: string, u2?: string) => {
      const n = n1 ?? n2;
      const u = u1 ?? u2;
      if (!n || !isBelowClaimed(n, u)) return full;
      return `actual stop distance is ${stopInfo.label}`;
    },
  );

  return out.replace(/\s{2,}/g, " ").trim();
}

export type CustomerAccountSummary = {
  items: { label: string; value: string }[];
  note: string | null;
};

/**
 * Formats internal `account_automation` and related risk context fields into
 * readable customer-facing items, never exposing raw JSON or internal `scan_audit`.
 */
export function buildCustomerAccountAutomationSummary(
  data: Record<string, any> | null | undefined,
): CustomerAccountSummary | null {
  if (!data || typeof data !== "object") return null;
  const auto =
    data.account_automation &&
    typeof data.account_automation === "object" &&
    !Array.isArray(data.account_automation)
      ? (data.account_automation as Record<string, any>)
      : null;
  const throttle =
    data.throttle && typeof data.throttle === "object" && !Array.isArray(data.throttle)
      ? (data.throttle as Record<string, any>)
      : null;
  const posContext = cleanResultString(data.total_open_positions_context);

  const items: { label: string; value: string }[] = [];
  if (auto) {
    const acctType = cleanResultString(auto.account_type);
    const phase = cleanResultString(auto.active_phase);
    if (acctType || phase) {
      items.push({
        label: "Account mode",
        value: [acctType, phase].filter(Boolean).join(" · "),
      });
    }
    const bal = cleanResultString(auto.balance) ?? (typeof auto.balance === "number" ? String(auto.balance) : null);
    if (bal) items.push({ label: "Tracked balance", value: bal });

    const dailyLosses = cleanResultString(auto.daily_losses_used);
    if (dailyLosses) items.push({ label: "Daily loss log", value: dailyLosses });

    if (typeof auto.drawdown_pct === "number" && Number.isFinite(auto.drawdown_pct)) {
      items.push({ label: "Current drawdown", value: `${auto.drawdown_pct.toFixed(2)}%` });
    }
    const bufferVal = cleanResultString(auto.buffer_remaining) ??
      (typeof auto.buffer_remaining === "number" && Number.isFinite(auto.buffer_remaining)
        ? String(auto.buffer_remaining)
        : null);
    if (bufferVal) items.push({ label: "Drawdown buffer remaining", value: bufferVal });
  }

  if (throttle && typeof throttle.active === "boolean") {
    items.push({
      label: "Loss-streak risk throttle",
      value: throttle.active ? "Active (risk halved to protect account)" : "Inactive (standard sizing)",
    });
  }

  if (!items.length && !posContext) return null;
  return { items, note: posContext };
}

export type ExecutionPresentationSummary = {
  /** Top badge text that separates execution-withheld from genuine neutral WAIT. */
  topBadgeLabel: string;
  /** Directional market bias from market_opportunity or trade_bias when directional. */
  marketDirection: string | null;
  /** Human label for execution permission. */
  executionAuthorizationLabel:
    | "Execution Withheld"
    | "Execution Authorized"
    | "Awaiting Confirmation"
    | "No Trade Setup";
  /** Why execution was withheld or restricted, separate from neutral market WAIT. */
  restrictionLabel: string | null;
  /** True when this result was downgraded/held due to existing-position awareness rather than neutral chart structure. */
  isWithheldByPosition: boolean;
};

export function resolveExecutionPresentationSummary(
  data: Record<string, any> | null | undefined,
  opts: { openPosAdvisory: boolean; actionable: boolean; hasPending: boolean },
): ExecutionPresentationSummary {
  const execStatus = cleanResultString(data?.execution_status);
  const oppBias = cleanResultString(data?.market_opportunity?.bias);
  const tradeBias = cleanResultString(data?.trade_bias);
  const marketDirection =
    oppBias ?? (isActionableBias(tradeBias) ? tradeBias : null);

  if (opts.openPosAdvisory) {
    let restrictionLabel = "Existing position restriction";
    if (execStatus === "clarification_required") {
      restrictionLabel = "Position confirmation required";
    } else if (execStatus === "additional_entry_unverified_exposure") {
      restrictionLabel = "Unverified existing exposure";
    } else if (execStatus === "reused_position_levels_blocked") {
      restrictionLabel = "Replicated existing position levels";
    } else if (execStatus === "existing_position_hold") {
      restrictionLabel = "Existing open position detected";
    }
    return {
      topBadgeLabel: "EXECUTION WITHHELD",
      marketDirection,
      executionAuthorizationLabel: "Execution Withheld",
      restrictionLabel,
      isWithheldByPosition: true,
    };
  }

  if (opts.actionable || opts.hasPending || execStatus === "additional_entry_authorized" || execStatus === "standard_entry") {
    return {
      topBadgeLabel: tradeBias ?? "SETUP",
      marketDirection,
      executionAuthorizationLabel: "Execution Authorized",
      restrictionLabel:
        execStatus === "additional_entry_authorized"
          ? "Explicit additional entry (existing exposure verified)"
          : null,
      isWithheldByPosition: false,
    };
  }

  if (/CONDITIONAL/i.test(tradeBias ?? "")) {
    return {
      topBadgeLabel: tradeBias ?? "CONDITIONAL",
      marketDirection,
      executionAuthorizationLabel: "Awaiting Confirmation",
      restrictionLabel: "Conditional trigger not yet met",
      isWithheldByPosition: false,
    };
  }

  return {
    topBadgeLabel: tradeBias ?? "WAIT",
    marketDirection,
    executionAuthorizationLabel: "No Trade Setup",
    restrictionLabel: "Genuine neutral / unconfirmed market conditions",
    isWithheldByPosition: false,
  };
}