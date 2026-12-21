import type { OpenPosition } from "@/lib/scan-shared";

export type RequestContext = "new_entry" | "manage_positions" | "additional_entry";

export type DetectedPositionStatus = "confirmed" | "suspected" | "none";

export type ChartDetectedPositionSummary = {
  status: DetectedPositionStatus;
  source: "chart_detected" | "user_input" | "none";
  direction: "Buy" | "Sell" | null;
  lot_size: number | null;
  entry: number | null;
  sl: number | null;
  tp: number | null;
  pair: string | null;
  label: string | null;
  reason: string | null;
  advisory_message: string | null;
  clarification_needed: boolean;
  pending_order_marker_ignored: boolean;
  historical_marker_ignored: boolean;
};

export type AdditionalEntryExposureContext = {
  existing_positions_count: number;
  directions: ("Buy" | "Sell")[];
  total_open_lots: number | null;
  same_direction_stacking: boolean;
  opposite_direction_conflict: boolean;
  has_unprotected_position: boolean;
  has_verified_position_context: boolean;
  exposure_summary: string;
};

export const UNKNOWN_BROKER_EXPOSURE_TEXT =
  "Broker account not connected — open positions unknown unless visible on the chart or entered manually.";

const PENDING_MARKER_RE =
  /\b(?:buy\s+limit|sell\s+limit|buy\s+stop|sell\s+stop|pending\s+order|resting\s+(?:limit|stop)|limit\s+order|stop\s+order)\b/i;

const HISTORICAL_MARKER_RE =
  /\b(?:historical\s+(?:trade|order|marker|deal)|closed\s+(?:trade|position|order)|past\s+(?:trade|execution)|trade\s+history|entry[-\s]+to[-\s]+exit\s+arrow|already\s+closed)\b/i;

const UNCERTAIN_POSITION_FLAG_RE =
  /\b(?:open_position_uncertain|suspected_open_position|uncertain_position_marker|ambiguous_position_marker)\b/i;

const CONFIRMED_POSITION_FLAG_RE = /\bopen_position_detected\b/i;

function numOrNull(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n =
    typeof value === "string" ? Number(value.replace(/[^0-9.\-]/g, "")) : Number(value);
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
}

function normDirection(value: unknown): "Buy" | "Sell" | null {
  if (typeof value !== "string") return null;
  const s = value.trim().toLowerCase();
  if (!s) return null;
  if (/^(buy|long|bull)/.test(s) || /\bbuy\b/.test(s)) return "Buy";
  if (/^(sell|short|bear)/.test(s) || /\bsell\b/.test(s)) return "Sell";
  return null;
}

export function extractFlagStrings(flags: unknown): string[] {
  if (Array.isArray(flags)) {
    return flags.map((f) => String(f ?? "").trim()).filter(Boolean);
  }
  if (typeof flags === "string" && flags.trim()) {
    return [flags.trim()];
  }
  if (flags && typeof flags === "object") {
    return Object.values(flags as Record<string, unknown>)
      .flatMap((v) => (Array.isArray(v) ? v : [v]))
      .map((v) => String(v ?? "").trim())
      .filter(Boolean);
  }
  return [];
}

function addFlag(existing: unknown, flag: string): any {
  if (Array.isArray(existing)) {
    return existing.some((f) => String(f ?? "").trim().toLowerCase() === flag.toLowerCase())
      ? existing
      : [...existing, flag];
  }
  if (typeof existing === "string" && existing.trim()) {
    return existing.toLowerCase().includes(flag.toLowerCase())
      ? existing
      : [existing.trim(), flag];
  }
  if (existing && typeof existing === "object") {
    const list = Array.isArray((existing as any).position_checks)
      ? (existing as any).position_checks
      : [];
    return list.includes(flag)
      ? existing
      : { ...(existing as Record<string, any>), position_checks: [...list, flag] };
  }
  return [flag];
}

function removeFlagsMatching(existing: unknown, pattern: RegExp): any {
  if (Array.isArray(existing)) {
    return existing.filter((f) => !pattern.test(String(f ?? "")));
  }
  if (typeof existing === "string") {
    return pattern.test(existing) ? [] : existing;
  }
  return existing;
}

function pickRawCandidate(parsed: Record<string, any>): Record<string, any> | null {
  const dp = parsed.detected_position;
  if (Array.isArray(dp) && dp[0] && typeof dp[0] === "object") return dp[0];
  if (dp && typeof dp === "object") return dp as Record<string, any>;
  if (Array.isArray(parsed.open_positions) && parsed.open_positions[0] && typeof parsed.open_positions[0] === "object") {
    return parsed.open_positions[0] as Record<string, any>;
  }
  if (parsed.open_position && typeof parsed.open_position === "object") {
    return parsed.open_position as Record<string, any>;
  }
  return null;
}

function buildConfirmedAdvisoryMessage(
  direction: "Buy" | "Sell" | null,
  pair: string | null,
  entry: number | null,
  lotSize: number | null,
): string {
  const dirLabel = direction ?? "open position";
  const pairLabel = pair || "this instrument";
  const parts: string[] = [];
  if (lotSize != null) parts.push(`${lotSize} lots`);
  if (entry != null) parts.push(`at ${entry}`);
  const detail = parts.length > 0 ? ` (${parts.join(" ")})` : "";
  return `You already hold a ${dirLabel} on ${pairLabel}${detail}. Use 'I'm already in a trade' to manage it, remove the platform lines and re-scan, or switch to Additional Entry to evaluate stacking explicitly.`;
}

function buildSuspectedAdvisoryMessage(reason?: string | null): string {
  const detail = reason?.trim() ? ` (${reason.trim()})` : "";
  return `Possible platform position or order lines were spotted on the chart${detail}, but an active filled trade could not be verified clearly. Use 'I'm already in a trade' if you hold an open position, or confirm no active trade is open / select Additional Entry before trading.`;
}

/**
 * Normalizes chart-detected open-position evidence from an entry scan while
 * distinguishing confirmed filled positions, uncertain/suspected markers,
 * resting pending orders, historical closed-trade markers, and clean charts.
 */
export function normalizeChartDetectedPosition(
  parsed: Record<string, any>,
  fallbackPair?: string | null,
): ChartDetectedPositionSummary {
  const candidate = pickRawCandidate(parsed);
  const flagStrings = extractFlagStrings(parsed.flags);
  const flagBlob = flagStrings.join(" | ");
  const hasConfirmedFlag =
    CONFIRMED_POSITION_FLAG_RE.test(flagBlob) || parsed.open_position_detected === true;
  const hasUncertainFlag = UNCERTAIN_POSITION_FLAG_RE.test(flagBlob);

  const candidateStatusRaw = String(candidate?.status ?? candidate?.marker_type ?? "")
    .trim()
    .toLowerCase();
  const labelText = [
    candidate?.label,
    candidate?.marker_type,
    candidate?.reason,
    candidate?.status,
    typeof parsed.no_entry_reason === "string" && hasConfirmedFlag ? parsed.no_entry_reason : null,
  ]
    .filter((v) => typeof v === "string" && v.trim())
    .join(" ");

  const isHistoricalMarker =
    candidateStatusRaw === "historical" ||
    candidateStatusRaw === "closed" ||
    HISTORICAL_MARKER_RE.test(
      [candidate?.marker_type, candidate?.label, candidate?.reason].filter(Boolean).join(" "),
    );
  if (isHistoricalMarker) {
    return {
      status: "none",
      source: "none",
      direction: null,
      lot_size: null,
      entry: null,
      sl: null,
      tp: null,
      pair: null,
      label: null,
      reason: null,
      advisory_message: null,
      clarification_needed: false,
      pending_order_marker_ignored: false,
      historical_marker_ignored: true,
    };
  }

  // Resting pending orders visible on MT4/MT5 (BUY/SELL LIMIT/STOP without a filled P&L badge)
  // must not trigger open_position_detected.
  const hasFilledBadgeSyntax = /\b(?:BUY|SELL)\s+\d+(?:\.\d+)?\s*,\s*[+-]?\d+(?:\.\d+)?/i.test(
    String(candidate?.label ?? ""),
  );
  const isPendingMarkerOnly =
    !hasFilledBadgeSyntax &&
    (candidateStatusRaw === "pending" ||
      candidateStatusRaw === "pending_order" ||
      PENDING_MARKER_RE.test(
        [candidate?.marker_type, candidate?.label, candidate?.reason].filter(Boolean).join(" "),
      ));
  if (isPendingMarkerOnly) {
    return {
      status: "none",
      source: "none",
      direction: null,
      lot_size: null,
      entry: null,
      sl: null,
      tp: null,
      pair: null,
      label: null,
      reason: null,
      advisory_message: null,
      clarification_needed: false,
      pending_order_marker_ignored: true,
      historical_marker_ignored: false,
    };
  }

  // Extract structured fields strictly from detected_position or explicit contract text.
  const candidateDirection = normDirection(candidate?.direction ?? candidate?.label);
  const noEntryAlreadyHoldMatch =
    typeof parsed.no_entry_reason === "string"
      ? parsed.no_entry_reason.match(/you\s+already\s+hold\s+(?:an?\s+)?(buy|sell)\b/i)
      : null;
  const fallbackContractDirection = normDirection(noEntryAlreadyHoldMatch?.[1]);
  const hasContractPhrase = fallbackContractDirection != null;

  const direction = candidateDirection ?? (hasConfirmedFlag || hasContractPhrase ? fallbackContractDirection : null);
  const lotSize = numOrNull(candidate?.lot_size ?? candidate?.lots);
  const entry = numOrNull(candidate?.entry ?? candidate?.entry_price);
  const sl = numOrNull(candidate?.sl ?? candidate?.stop_loss);
  const tp = numOrNull(candidate?.tp ?? candidate?.take_profit);
  const pair =
    typeof (candidate?.pair ?? parsed.detected_pair ?? fallbackPair) === "string"
      ? String(candidate?.pair ?? parsed.detected_pair ?? fallbackPair)
          .trim()
          .toUpperCase()
      : null;
  const label =
    typeof candidate?.label === "string" && candidate.label.trim()
      ? candidate.label.trim()
      : null;
  const reason =
    typeof candidate?.reason === "string" && candidate.reason.trim()
      ? candidate.reason.trim()
      : null;

  const isExplicitlySuspected =
    hasUncertainFlag ||
    candidateStatusRaw === "suspected" ||
    candidateStatusRaw === "uncertain" ||
    candidateStatusRaw === "ambiguous";

  const hasConcreteCandidateEvidence =
    candidate != null &&
    candidateStatusRaw !== "none" &&
    (direction != null || entry != null || sl != null || tp != null || lotSize != null || label != null);

  if (isExplicitlySuspected) {
    const clarificationReason = reason ?? label ?? (labelText || null);
    return {
      status: "suspected",
      source: "chart_detected",
      direction,
      lot_size: lotSize,
      entry,
      sl,
      tp,
      pair,
      label,
      reason: clarificationReason,
      advisory_message: buildSuspectedAdvisoryMessage(clarificationReason),
      clarification_needed: true,
      pending_order_marker_ignored: false,
      historical_marker_ignored: false,
    };
  }

  const hasStrongConfirmedEvidence =
    hasConfirmedFlag ||
    hasContractPhrase ||
    (hasConcreteCandidateEvidence &&
      (candidateStatusRaw === "confirmed" ||
        hasFilledBadgeSyntax ||
        (direction != null && (entry != null || lotSize != null || (sl != null && tp != null)))));

  if (hasStrongConfirmedEvidence) {
    return {
      status: "confirmed",
      source: "chart_detected",
      direction,
      lot_size: lotSize,
      entry,
      sl,
      tp,
      pair,
      label,
      reason,
      advisory_message: buildConfirmedAdvisoryMessage(direction, pair, entry, lotSize),
      clarification_needed: false,
      pending_order_marker_ignored: false,
      historical_marker_ignored: false,
    };
  }

  if (hasConcreteCandidateEvidence) {
    // Partial platform markers without clear BUY/SELL filled badge require clarification rather than inventing a position.
    const clarificationReason =
      reason ??
      label ??
      "Partial platform SL/TP or price lines observed without a clear filled position badge.";
    return {
      status: "suspected",
      source: "chart_detected",
      direction,
      lot_size: lotSize,
      entry,
      sl,
      tp,
      pair,
      label,
      reason: clarificationReason,
      advisory_message: buildSuspectedAdvisoryMessage(clarificationReason),
      clarification_needed: true,
      pending_order_marker_ignored: false,
      historical_marker_ignored: false,
    };
  }

  return {
    status: "none",
    source: "none",
    direction: null,
    lot_size: null,
    entry: null,
    sl: null,
    tp: null,
    pair: null,
    label: null,
    reason: null,
    advisory_message: null,
    clarification_needed: false,
    pending_order_marker_ignored: false,
    historical_marker_ignored: false,
  };
}

function clearOrderFieldsOnAdvisory(out: Record<string, any>) {
  for (const key of [
    "entry",
    "stop_loss",
    "take_profit",
    "entry_zone_low",
    "entry_zone_high",
    "entry_order_type",
    "tp1",
    "tp2",
    "tp3",
    "pending_order_type",
    "pending_entry",
    "pending_stop_loss",
    "pending_take_profit",
    "pending_lot_size",
    "pending_note",
    "break_even_trigger",
    "conditional_entry",
    "risk_reward_ratio",
  ]) {
    if (key in out) out[key] = null;
  }
  out.suggested_lot_size = undefined;
  if ("lot_size_recommendation" in out) out.lot_size_recommendation = "N/A";
  if (out.execution && typeof out.execution === "object") {
    for (const k of Object.keys(out.execution)) out.execution[k] = null;
  }
  if (out.pending_order && typeof out.pending_order === "object") {
    for (const k of Object.keys(out.pending_order)) out.pending_order[k] = null;
  }
  if (out.counter_trade && typeof out.counter_trade === "object") {
    for (const k of Object.keys(out.counter_trade)) out.counter_trade[k] = null;
  }
}

export function buildAdditionalEntryExposureContext(args: {
  pair: string;
  userPositions?: readonly OpenPosition[] | null;
  chartDetected?: ChartDetectedPositionSummary | null;
  intendedDirection?: "Buy" | "Sell" | null;
}): AdditionalEntryExposureContext {
  const verifiedList: { direction: "Buy" | "Sell"; lot_size: number | null; sl: number | null }[] = [];
  for (const pos of args.userPositions ?? []) {
    if (!pos) continue;
    verifiedList.push({
      direction: pos.direction,
      lot_size: typeof pos.lot_size === "number" && Number.isFinite(pos.lot_size) ? pos.lot_size : null,
      sl: typeof pos.sl === "number" && Number.isFinite(pos.sl) ? pos.sl : null,
    });
  }
  if (
    verifiedList.length === 0 &&
    args.chartDetected &&
    args.chartDetected.status === "confirmed" &&
    args.chartDetected.direction
  ) {
    verifiedList.push({
      direction: args.chartDetected.direction,
      lot_size: args.chartDetected.lot_size,
      sl: args.chartDetected.sl,
    });
  }

  const directions = Array.from(new Set(verifiedList.map((p) => p.direction)));
  const lots = verifiedList.map((p) => p.lot_size).filter((n): n is number => n != null && n > 0);
  const totalLots =
    lots.length > 0 ? Math.round(lots.reduce((a, b) => a + b, 0) * 1000) / 1000 : null;
  const intended = args.intendedDirection ?? null;
  const sameDirection =
    intended != null ? verifiedList.some((p) => p.direction === intended) : false;
  const oppositeDirection =
    intended != null ? verifiedList.some((p) => p.direction !== intended) : false;
  const hasUnprotected = verifiedList.some((p) => p.sl == null);

  let exposureSummary: string;
  if (verifiedList.length === 0) {
    exposureSummary =
      "Additional entry requested without typed open-position numbers (broker not connected — verify total combined risk and stop losses across all live positions before placing another order).";
  } else {
    const lotText = totalLots != null ? ` totalling ${totalLots} lots` : "";
    const parts = [
      `Existing ${args.pair} exposure: ${verifiedList.length} ${directions.join("/")} position(s)${lotText}.`,
    ];
    if (sameDirection) {
      parts.push("Same-direction stacking increases total risk on this instrument.");
    }
    if (oppositeDirection) {
      parts.push("Opposite-direction entry conflicts with an open position (hedging / prop-firm rules may apply).");
    }
    if (hasUnprotected) {
      parts.push("At least one existing position has no verified SL.");
    }
    exposureSummary = parts.join(" ");
  }

  return {
    existing_positions_count: verifiedList.length,
    directions,
    total_open_lots: totalLots,
    same_direction_stacking: sameDirection,
    opposite_direction_conflict: oppositeDirection,
    has_unprotected_position: hasUnprotected,
    has_verified_position_context: (args.userPositions?.length ?? 0) > 0,
    exposure_summary: exposureSummary,
  };
}

/**
 * Normalizes `total_open_positions_context` when broker exposure is unknown so
 * phrases like "No positions provided." do not mislead traders into thinking
 * the app verified zero open trades.
 */
export function sanitizeUnknownBrokerPositionsContext(
  raw: unknown,
  opts: {
    openPositionsProvided: boolean;
    detectedPosition?: ChartDetectedPositionSummary | null;
  },
): string | null | undefined {
  const det = opts.detectedPosition;
  if (det && det.status === "confirmed") {
    const bits = [det.direction, det.lot_size != null ? `${det.lot_size} lots` : null]
      .filter(Boolean)
      .join(" ");
    const label = bits ? `${bits} position` : "open position";
    return `Open ${label} detected on chart (broker account not connected — other open positions remain unknown).`;
  }
  if (det && det.status === "suspected") {
    return "Possible open position markers spotted on chart (broker account not connected — confirm open exposure manually).";
  }
  if (typeof raw !== "string") return raw as null | undefined;
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  if (
    !opts.openPositionsProvided &&
    /^\s*(?:no\s+(?:(?:open|active|current|existing)\s+)?positions?(?:\s+provided)?|none(?:\s+provided)?|not\s+provided|unknown)\b/i.test(
      trimmed,
    )
  ) {
    return UNKNOWN_BROKER_EXPOSURE_TEXT;
  }
  return raw;
}

/**
 * Enforces the Master Prompt v39.0 POSITION MARKER PRIORITY contract on parsed
 * entry-mode results BEFORE safety repair, sizing, billing, persistence, and
 * community auto-posting.
 */
export function applyOpenPositionAwarenessContract<T extends Record<string, any>>(
  parsed: T,
  ctx: {
    isBinary?: boolean;
    isManagement?: boolean;
    requestContext: RequestContext;
    pair: string;
    userPositions?: readonly OpenPosition[] | null;
  },
): {
  result: T;
  detectedPosition: ChartDetectedPositionSummary;
  enforcedOpenPositionWait: boolean;
  additionalEntryContext: AdditionalEntryExposureContext | null;
} {
  const out: Record<string, any> = parsed;
  if (ctx.isBinary || ctx.isManagement) {
    return {
      result: out as T,
      detectedPosition: normalizeChartDetectedPosition({}),
      enforcedOpenPositionWait: false,
      additionalEntryContext: null,
    };
  }

  out.request_context = ctx.requestContext;
  const detected = normalizeChartDetectedPosition(out, ctx.pair);

  // Clear false open_position_detected flags if markers were verified as pending/historical.
  if (detected.status === "none" && (detected.pending_order_marker_ignored || detected.historical_marker_ignored)) {
    out.flags = removeFlagsMatching(
      out.flags,
      /^(?:open_position_detected|open_position_uncertain|suspected_open_position)$/i,
    );
    out.open_position_detected = false;
    out.detected_position = null;
  }

  if (ctx.requestContext !== "additional_entry" && (detected.status === "confirmed" || detected.status === "suspected")) {
    const isConfirmed = detected.status === "confirmed";
    clearOrderFieldsOnAdvisory(out);
    out.trade_bias = "WAIT";
    out.execution_authorization = "wait";
    if (out.rationale && typeof out.rationale === "object") out.rationale.verdict = "WAIT";
    if (out.confidence && typeof out.confidence === "object") out.confidence.verdict = "WAIT";

    out.open_position_detected = isConfirmed;
    out.detected_position = detected;
    out.no_entry_reason = detected.advisory_message;
    out.flags = addFlag(
      removeFlagsMatching(
        out.flags,
        isConfirmed
          ? UNCERTAIN_POSITION_FLAG_RE
          : CONFIRMED_POSITION_FLAG_RE,
      ),
      isConfirmed ? "open_position_detected" : "open_position_uncertain",
    );

    if (detected.historical_marker_ignored === false) {
      out.total_open_positions_context = sanitizeUnknownBrokerPositionsContext(
        out.total_open_positions_context,
        {
          openPositionsProvided: Boolean(ctx.userPositions?.length),
          detectedPosition: detected,
        },
      );
    }

    return {
      result: out as T,
      detectedPosition: detected,
      enforcedOpenPositionWait: true,
      additionalEntryContext: null,
    };
  }

  if (ctx.requestContext === "additional_entry") {
    const dir = normDirection(out.trade_bias ?? out.pending_order_type);
    const additionalEntryContext = buildAdditionalEntryExposureContext({
      pair: ctx.pair,
      userPositions: ctx.userPositions,
      chartDetected: detected,
      intendedDirection: dir,
    });
    out.open_position_detected = false;
    out.detected_position = detected.status !== "none" ? detected : null;
    out.additional_entry_context = additionalEntryContext;
    out.flags = addFlag(
      removeFlagsMatching(out.flags, CONFIRMED_POSITION_FLAG_RE),
      "additional_entry_requested",
    );
    return {
      result: out as T,
      detectedPosition: detected,
      enforcedOpenPositionWait: false,
      additionalEntryContext,
    };
  }

  out.open_position_detected = false;
  out.detected_position = null;
  out.total_open_positions_context = sanitizeUnknownBrokerPositionsContext(
    out.total_open_positions_context,
    {
      openPositionsProvided: Boolean(ctx.userPositions?.length),
      detectedPosition: detected,
    },
  );

  return {
    result: out as T,
    detectedPosition: detected,
    enforcedOpenPositionWait: false,
    additionalEntryContext: null,
  };
}

/**
 * True when a scan result (live or reloaded from `trades`) represents an
 * existing-position advisory or uncertain-marker clarification that must stay
 * private and cannot be published as an executable community setup.
 */
export function isOpenPositionAdvisoryResult(data: Record<string, any> | null | undefined): boolean {
  if (!data || typeof data !== "object") return false;
  if (data.open_position_detected === true) return true;
  const audit =
    data.scan_audit && typeof data.scan_audit === "object"
      ? (data.scan_audit as Record<string, any>)
      : null;
  if (audit?.open_position_detected === true) return true;
  const dp =
    data.detected_position && typeof data.detected_position === "object" && !Array.isArray(data.detected_position)
      ? (data.detected_position as Record<string, any>)
      : null;
  if (dp && (dp.status === "confirmed" || dp.status === "suspected") && data.request_context !== "additional_entry") {
    return true;
  }
  const flagBlob = extractFlagStrings(data.flags).join(" | ");
  if (
    (CONFIRMED_POSITION_FLAG_RE.test(flagBlob) || UNCERTAIN_POSITION_FLAG_RE.test(flagBlob)) &&
    data.request_context !== "additional_entry"
  ) {
    return true;
  }
  return false;
}

/**
 * Converts a chart-detected position summary into the pre-filled form row
 * used when the user redirects to Trade Management or Additional Entry.
 */
export function toPrefilledPositionDraft(
  detected: Partial<ChartDetectedPositionSummary> | null | undefined,
): {
  direction: "Buy" | "Sell";
  entry: string;
  sl: string;
  tp: string;
  lot: string;
} {
  return {
    direction: detected?.direction === "Sell" ? "Sell" : "Buy",
    entry: detected?.entry != null && Number.isFinite(Number(detected.entry)) ? String(detected.entry) : "",
    sl: detected?.sl != null && Number.isFinite(Number(detected.sl)) ? String(detected.sl) : "",
    tp: detected?.tp != null && Number.isFinite(Number(detected.tp)) ? String(detected.tp) : "",
    lot:
      detected?.lot_size != null && Number.isFinite(Number(detected.lot_size))
        ? String(detected.lot_size)
        : "",
  };
}
