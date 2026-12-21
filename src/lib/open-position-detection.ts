import {
  isCryptoSymbol,
  normalizePair,
  pairCurrencies,
  type OpenPosition,
} from "@/lib/scan-shared";

export type RequestContext = "new_entry" | "manage_positions" | "additional_entry";

export type DetectedPositionStatus = "confirmed" | "suspected" | "none";
export type ChartDetectionStatus = "confirmed" | "suspected" | "none" | "unknown";

export type NumericPositionField =
  | "direction"
  | "entry"
  | "current_price"
  | "lot_size"
  | "floating_pnl";

export type PositionNumericVerificationStatus =
  | "verified"
  | "inconsistent"
  | "unverified_missing_fields"
  | "unavailable_spec";

export type PositionNumericVerification = {
  status: PositionNumericVerificationStatus;
  contract_size: number | null;
  contract_spec_source: "standard_spot_fx" | "standard_metal" | "unknown_cfd_spec";
  quote_currency: string | null;
  floating_pnl_currency: string | null;
  quote_to_pnl_rate: number | null;
  expected_floating_pnl: number | null;
  observed_floating_pnl: number | null;
  discrepancy_amount: number | null;
  tolerance_amount: number | null;
  implied_entry_from_pnl: number | null;
  uncertain_fields: NumericPositionField[];
  message: string | null;
};

export type DetectedPositionItem = {
  instrument: string | null;
  direction: "Buy" | "Sell" | null;
  entry: number | null;
  current_price: number | null;
  sl: number | null;
  tp: number | null;
  lot_size: number | null;
  floating_pnl: number | null;
  floating_pnl_currency: string | null;
  label: string | null;
  status: DetectedPositionStatus;
  reason: string | null;
  numeric_verification?: PositionNumericVerification;
};

export type ChartPositionDetectionResult = {
  status: ChartDetectionStatus;
  source: "chart_meta" | "server_fallback" | "entry_model" | "user_input" | "unavailable" | "none";
  positions: DetectedPositionItem[];
  current_price: number | null;
  ignored_pending_orders: string[];
  ignored_historical_markers: string[];
  reason: string | null;
  clarification_needed: boolean;
  verified: boolean;
  image_sha256: string | null;
};

export type ChartDetectedPositionSummary = DetectedPositionItem & {
  source: ChartPositionDetectionResult["source"];
  pair: string | null;
  advisory_message: string | null;
  clarification_needed: boolean;
  pending_order_marker_ignored: boolean;
  historical_marker_ignored: boolean;
  positions_count: number;
};

export type MarketOpportunityAssessment = {
  bias: string | null;
  order_type: string | null;
  score: number | null;
  confidence_pct: number | null;
  gates_passed: number | null;
  gates_total: number | null;
  alignment: "aligned" | "conflicting" | "mixed" | "neutral" | "unknown";
  alignment_explanation: string;
};

export type AdditionalEntryExposureContext = {
  existing_positions_count: number;
  directions: ("Buy" | "Sell")[];
  total_open_lots: number | null;
  same_direction_stacking: boolean;
  opposite_direction_conflict: boolean;
  has_unprotected_position: boolean;
  has_verified_position_context: boolean;
  exposure_source: "chart_verified" | "user_supplied" | "combined" | "unverified";
  exposure_summary: string;
  account_scope_note: string;
};

export const UNKNOWN_BROKER_EXPOSURE_TEXT =
  "Broker account not connected — chart-visible positions do not represent your entire broker account; open exposure outside this screenshot remains unknown unless entered manually.";

export const ACCOUNT_SCOPE_DISCLAIMER =
  "Chart-visible positions reflect only what is visible on this screenshot and do not represent your entire broker account.";

const PENDING_MARKER_RE =
  /\b(?:buy\s+limit|sell\s+limit|buy\s+stop|sell\s+stop|pending\s+order|resting\s+(?:limit|stop)|limit\s+order|stop\s+order)\b/i;

const HISTORICAL_MARKER_RE =
  /\b(?:historical\s+(?:trade|order|marker|deal|arrow)|closed\s+(?:trade|position|order|deal)|past\s+(?:trade|execution)|trade\s+history|entry[-\s]+to[-\s]+exit\s+arrow|already\s+closed)\b/i;

const UNCERTAIN_POSITION_FLAG_RE =
  /\b(?:open_position_uncertain|suspected_open_position|uncertain_position_marker|ambiguous_position_marker|position_detection_unavailable)\b/i;

const CONFIRMED_POSITION_FLAG_RE = /\bopen_position_detected\b/i;

function positiveNumOrNull(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n =
    typeof value === "string" ? Number(value.replace(/[^0-9.\-]/g, "")) : Number(value);
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
}

function signedNumOrNull(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n =
    typeof value === "string" ? Number(value.replace(/[^0-9.\-]/g, "")) : Number(value);
  return typeof n === "number" && Number.isFinite(n) ? n : null;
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

function parseFloatingFromLabel(label: unknown): {
  pnl: number | null;
  currency: string | null;
  lots: number | null;
  hasFilledBadge: boolean;
} {
  if (typeof label !== "string" || !label.trim()) {
    return { pnl: null, currency: null, lots: null, hasFilledBadge: false };
  }
  const m = label.match(
    /\b(?:BUY|SELL)\s+(\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:,\d{3})*(?:\.\d+)?)(?:\s*([A-Z]{3}))?/i,
  );
  if (!m) {
    return { pnl: null, currency: null, lots: null, hasFilledBadge: false };
  }
  const lots = Number(m[1]);
  const pnl = Number(m[2].replace(/,/g, ""));
  return {
    lots: Number.isFinite(lots) && lots > 0 ? lots : null,
    pnl: Number.isFinite(pnl) ? pnl : null,
    currency: m[3] ? m[3].toUpperCase() : null,
    hasFilledBadge: true,
  };
}

function emptyDetectedSummary(
  source: ChartPositionDetectionResult["source"] = "none",
): ChartDetectedPositionSummary {
  return {
    instrument: null,
    direction: null,
    entry: null,
    current_price: null,
    sl: null,
    tp: null,
    lot_size: null,
    floating_pnl: null,
    floating_pnl_currency: null,
    label: null,
    status: "none",
    reason: null,
    source,
    pair: null,
    advisory_message: null,
    clarification_needed: false,
    pending_order_marker_ignored: false,
    historical_marker_ignored: false,
    positions_count: 0,
  };
}

function normalizeCandidateItem(
  raw: Record<string, any>,
  fallbackPair?: string | null,
  fallbackCurrentPrice?: number | null,
): {
  kind: "confirmed" | "suspected" | "pending_ignored" | "historical_ignored" | "none";
  item: DetectedPositionItem | null;
  ignoredLabel: string | null;
} {
  const statusRaw = String(raw.status ?? raw.marker_type ?? "").trim().toLowerCase();
  const label = typeof raw.label === "string" && raw.label.trim() ? raw.label.trim() : null;
  const reason = typeof raw.reason === "string" && raw.reason.trim() ? raw.reason.trim() : null;
  const markerBlob = [raw.marker_type, label, reason].filter(Boolean).join(" ");

  if (
    statusRaw === "historical" ||
    statusRaw === "closed" ||
    HISTORICAL_MARKER_RE.test(markerBlob)
  ) {
    return { kind: "historical_ignored", item: null, ignoredLabel: label ?? reason ?? "historical" };
  }

  const badge = parseFloatingFromLabel(label);
  const isPendingOnly =
    !badge.hasFilledBadge &&
    (statusRaw === "pending" ||
      statusRaw === "pending_order" ||
      PENDING_MARKER_RE.test(markerBlob));
  if (isPendingOnly) {
    return { kind: "pending_ignored", item: null, ignoredLabel: label ?? reason ?? "pending_order" };
  }

  if (statusRaw === "none") {
    return { kind: "none", item: null, ignoredLabel: null };
  }

  const direction = normDirection(raw.direction ?? label);
  const entry = positiveNumOrNull(raw.entry ?? raw.entry_price);
  const currentPrice =
    positiveNumOrNull(raw.current_price ?? raw.live_price) ?? fallbackCurrentPrice ?? null;
  const sl = positiveNumOrNull(raw.sl ?? raw.stop_loss);
  const tp = positiveNumOrNull(raw.tp ?? raw.take_profit);
  const lotSize = positiveNumOrNull(raw.lot_size ?? raw.lots) ?? badge.lots;
  const floatingPnl = signedNumOrNull(raw.floating_pnl ?? raw.floating_pl ?? raw.pnl) ?? badge.pnl;
  const floatingCcy =
    typeof raw.floating_pnl_currency === "string" && raw.floating_pnl_currency.trim()
      ? raw.floating_pnl_currency.trim().toUpperCase()
      : badge.currency ?? (floatingPnl != null ? "USD" : null);
  const instrumentRaw = raw.instrument ?? raw.pair ?? fallbackPair ?? null;
  const instrument =
    typeof instrumentRaw === "string" && instrumentRaw.trim()
      ? instrumentRaw.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20)
      : null;

  const hasAnyNumericOrDir =
    direction != null ||
    entry != null ||
    sl != null ||
    tp != null ||
    lotSize != null ||
    floatingPnl != null ||
    label != null;
  if (!hasAnyNumericOrDir) {
    return { kind: "none", item: null, ignoredLabel: null };
  }

  const explicitSuspected =
    statusRaw === "suspected" || statusRaw === "uncertain" || statusRaw === "ambiguous";
  const hasEssentialConfirmedEvidence =
    !explicitSuspected &&
    direction != null &&
    (badge.hasFilledBadge || entry != null || lotSize != null || (sl != null && tp != null));

  const itemStatus: DetectedPositionStatus = hasEssentialConfirmedEvidence ? "confirmed" : "suspected";
  const clarificationReason =
    itemStatus === "suspected"
      ? reason ?? label ?? "Unclear position markers on chart; direction or trade details need confirmation."
      : reason;

  const baseItem: DetectedPositionItem = {
    instrument,
    direction,
    entry,
    current_price: currentPrice,
    sl,
    tp,
    lot_size: lotSize,
    floating_pnl: floatingPnl,
    floating_pnl_currency: floatingCcy,
    label,
    status: itemStatus,
    reason: clarificationReason,
  };
  baseItem.numeric_verification = verifyChartPositionNumericConsistency(baseItem, {
    hasFilledBadge: badge.hasFilledBadge,
  });

  return {
    kind: itemStatus,
    item: baseItem,
    ignoredLabel: null,
  };
}

/**
 * Resolves a verified contract multiplier ONLY for standard FX and spot metals.
 * Never assumes every instrument uses the 100-oz XAUUSD contract specification:
 * crypto, indices, stocks, cent/micro variants, and unknown CFDs return `null` so
 * callers report the consistency check as unavailable instead of misfiring.
 */
export function resolveVerifiedInstrumentSpec(
  pair?: string | null,
  market?: string | null,
): {
  contractSize: number | null;
  specSource: PositionNumericVerification["contract_spec_source"];
  base: string | null;
  quote: string | null;
  priceDecimalDigits: number;
  spreadTolerancePrice: number;
  reason: string | null;
} {
  const rawUpper = String(pair ?? "").trim().toUpperCase();
  const norm = normalizePair(pair);
  const marketLower = String(market ?? "").trim().toLowerCase();

  if (!norm) {
    return {
      contractSize: null,
      specSource: "unknown_cfd_spec",
      base: null,
      quote: null,
      priceDecimalDigits: 5,
      spreadTolerancePrice: 0,
      reason: "Instrument symbol is missing.",
    };
  }

  // Non-standard account tiers (cent/nano/micro) or non-spot asset classes have
  // broker-dependent contract sizes — never force standard spot FX/metal multipliers.
  if (
    marketLower.includes("crypto") ||
    marketLower.includes("ind") ||
    marketLower.includes("stock") ||
    marketLower.includes("share") ||
    marketLower.includes("binary") ||
    isCryptoSymbol(norm) ||
    /(?:CENT|NANO|MINI)$/i.test(rawUpper.replace(/[^A-Z0-9]/g, ""))
  ) {
    return {
      contractSize: null,
      specSource: "unknown_cfd_spec",
      base: null,
      quote: null,
      priceDecimalDigits: 2,
      spreadTolerancePrice: 0,
      reason: `Broker contract multiplier varies for ${rawUpper || norm} and is unverified.`,
    };
  }

  if (norm.startsWith("XAU")) {
    const { base, quote } = pairCurrencies(norm);
    return {
      contractSize: 100,
      specSource: "standard_metal",
      base: base ?? "XAU",
      quote: quote ?? "USD",
      priceDecimalDigits: 2,
      spreadTolerancePrice: 0.6,
      reason: null,
    };
  }

  if (norm.startsWith("XAG")) {
    const { base, quote } = pairCurrencies(norm);
    return {
      contractSize: 5_000,
      specSource: "standard_metal",
      base: base ?? "XAG",
      quote: quote ?? "USD",
      priceDecimalDigits: 3,
      spreadTolerancePrice: 0.05,
      reason: null,
    };
  }

  if (norm.startsWith("XPT") || norm.startsWith("XPD")) {
    const { base, quote } = pairCurrencies(norm);
    return {
      contractSize: 100,
      specSource: "standard_metal",
      base: base ?? norm.slice(0, 3),
      quote: quote ?? "USD",
      priceDecimalDigits: 2,
      spreadTolerancePrice: 0.8,
      reason: null,
    };
  }

  if (/^[A-Z]{6}$/.test(norm)) {
    const { base, quote } = pairCurrencies(norm);
    const isJpy = quote === "JPY";
    return {
      contractSize: 100_000,
      specSource: "standard_spot_fx",
      base,
      quote,
      priceDecimalDigits: isJpy ? 3 : 5,
      spreadTolerancePrice: isJpy ? 0.035 : 0.00035,
      reason: null,
    };
  }

  return {
    contractSize: null,
    specSource: "unknown_cfd_spec",
    base: null,
    quote: null,
    priceDecimalDigits: 2,
    spreadTolerancePrice: 0,
    reason: `Instrument "${rawUpper || norm}" does not match a standard spot FX/metal contract convention.`,
  };
}

function roundToDecimals(n: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(n * factor) / factor;
}

/**
 * Deterministically validates extracted position numbers (direction, entry,
 * current_price, lot_size, floating_pnl) using verified contract specifications,
 * currency conversion, price precision, and realistic spread/commission tolerance.
 * Never silently overwrites extracted broker fields.
 */
export function verifyChartPositionNumericConsistency(
  pos: Partial<DetectedPositionItem>,
  opts?: {
    market?: string | null;
    quoteToPnlRate?: number | null;
    hasFilledBadge?: boolean;
  },
): PositionNumericVerification {
  const spec = resolveVerifiedInstrumentSpec(pos.instrument, opts?.market);
  const pnlCcy = pos.floating_pnl_currency
    ? pos.floating_pnl_currency.trim().toUpperCase()
    : spec.quote;

  const missingFields: NumericPositionField[] = [];
  if (pos.direction !== "Buy" && pos.direction !== "Sell") missingFields.push("direction");
  if (typeof pos.entry !== "number" || !Number.isFinite(pos.entry) || pos.entry <= 0) {
    missingFields.push("entry");
  }
  if (
    typeof pos.current_price !== "number" ||
    !Number.isFinite(pos.current_price) ||
    pos.current_price <= 0
  ) {
    missingFields.push("current_price");
  }
  if (typeof pos.lot_size !== "number" || !Number.isFinite(pos.lot_size) || pos.lot_size <= 0) {
    missingFields.push("lot_size");
  }
  if (typeof pos.floating_pnl !== "number" || !Number.isFinite(pos.floating_pnl)) {
    missingFields.push("floating_pnl");
  }

  if (spec.contractSize == null || !spec.quote) {
    return {
      status: "unavailable_spec",
      contract_size: null,
      contract_spec_source: "unknown_cfd_spec",
      quote_currency: spec.quote,
      floating_pnl_currency: pnlCcy ?? null,
      quote_to_pnl_rate: null,
      expected_floating_pnl: null,
      observed_floating_pnl:
        typeof pos.floating_pnl === "number" && Number.isFinite(pos.floating_pnl)
          ? pos.floating_pnl
          : null,
      discrepancy_amount: null,
      tolerance_amount: null,
      implied_entry_from_pnl: null,
      uncertain_fields: missingFields,
      message:
        spec.reason ??
        "Numeric P&L consistency check unavailable because instrument contract specifications are unknown.",
    };
  }

  if (missingFields.length > 0) {
    return {
      status: "unverified_missing_fields",
      contract_size: spec.contractSize,
      contract_spec_source: spec.specSource,
      quote_currency: spec.quote,
      floating_pnl_currency: pnlCcy ?? null,
      quote_to_pnl_rate: null,
      expected_floating_pnl: null,
      observed_floating_pnl:
        typeof pos.floating_pnl === "number" && Number.isFinite(pos.floating_pnl)
          ? pos.floating_pnl
          : null,
      discrepancy_amount: null,
      tolerance_amount: null,
      implied_entry_from_pnl: null,
      uncertain_fields: missingFields,
      message: `Cannot cross-check extracted P&L because ${missingFields.join(", ")} could not be read clearly; please confirm only: ${missingFields.join(", ")}.`,
    };
  }

  const direction = pos.direction!;
  const entry = pos.entry!;
  const currentPrice = pos.current_price!;
  const lotSize = pos.lot_size!;
  const observedPnl = pos.floating_pnl!;

  let rate: number | null = null;
  if (!pnlCcy || pnlCcy === spec.quote) {
    rate = 1;
  } else if (spec.base && pnlCcy === spec.base && currentPrice > 0) {
    rate = 1 / currentPrice;
  } else if (
    typeof opts?.quoteToPnlRate === "number" &&
    Number.isFinite(opts.quoteToPnlRate) &&
    opts.quoteToPnlRate > 0
  ) {
    rate = opts.quoteToPnlRate;
  }

  if (rate == null) {
    return {
      status: "unavailable_spec",
      contract_size: spec.contractSize,
      contract_spec_source: spec.specSource,
      quote_currency: spec.quote,
      floating_pnl_currency: pnlCcy ?? null,
      quote_to_pnl_rate: null,
      expected_floating_pnl: null,
      observed_floating_pnl: observedPnl,
      discrepancy_amount: null,
      tolerance_amount: null,
      implied_entry_from_pnl: null,
      uncertain_fields: [],
      message: `Numeric P&L consistency check unavailable: ${spec.quote} to ${pnlCcy} conversion rate is not available.`,
    };
  }

  const signedMove = direction === "Buy" ? currentPrice - entry : entry - currentPrice;
  const expectedPnl = roundToDecimals(signedMove * lotSize * spec.contractSize * rate, 2);
  const discrepancy = roundToDecimals(Math.abs(expectedPnl - observedPnl), 2);
  const spreadCash = spec.spreadTolerancePrice * lotSize * spec.contractSize * rate;
  const commissionBuffer = Math.max(1.0, lotSize * 15) * (rate !== 1 ? Math.max(0.1, rate) : 1);
  const fxBuffer = rate !== 1 ? Math.abs(expectedPnl) * 0.02 : 0;
  const tolerance = roundToDecimals(spreadCash + commissionBuffer + fxBuffer, 2);

  // Compute implied entry solely for operator diagnostic transparency (NEVER overwrite entry!)
  const denom = lotSize * spec.contractSize * rate;
  const impliedSignedMove = denom > 0 ? observedPnl / denom : 0;
  const impliedEntry =
    denom > 0
      ? roundToDecimals(
          direction === "Buy" ? currentPrice - impliedSignedMove : currentPrice + impliedSignedMove,
          spec.priceDecimalDigits,
        )
      : null;

  if (discrepancy <= tolerance) {
    return {
      status: "verified",
      contract_size: spec.contractSize,
      contract_spec_source: spec.specSource,
      quote_currency: spec.quote,
      floating_pnl_currency: pnlCcy ?? spec.quote,
      quote_to_pnl_rate: rate,
      expected_floating_pnl: expectedPnl,
      observed_floating_pnl: observedPnl,
      discrepancy_amount: discrepancy,
      tolerance_amount: tolerance,
      implied_entry_from_pnl: impliedEntry,
      uncertain_fields: [],
      message: null,
    };
  }

  const badge = parseFloatingFromLabel(pos.label);
  const hasExplicitBadge = Boolean(opts?.hasFilledBadge || badge.hasFilledBadge);
  // When BUY/SELL + lot_size + floating_pnl came from the explicit MT4/MT5 position badge,
  // ask the trader to confirm only the axis-read price fields (primarily `entry`, or `current_price`).
  const affectedFields: NumericPositionField[] = hasExplicitBadge
    ? ["entry", "current_price"]
    : ["entry", "current_price", "lot_size", "floating_pnl"];

  const ccyLabel = pnlCcy ?? spec.quote;
  return {
    status: "inconsistent",
    contract_size: spec.contractSize,
    contract_spec_source: spec.specSource,
    quote_currency: spec.quote,
    floating_pnl_currency: ccyLabel,
    quote_to_pnl_rate: rate,
    expected_floating_pnl: expectedPnl,
    observed_floating_pnl: observedPnl,
    discrepancy_amount: discrepancy,
    tolerance_amount: tolerance,
    implied_entry_from_pnl: impliedEntry,
    uncertain_fields: affectedFields,
    message:
      `Extracted entry (${entry}) with current price (${currentPrice}) implies ${expectedPnl >= 0 ? "+" : ""}${expectedPnl.toFixed(2)} ${ccyLabel} on ${lotSize} lots (standard ${spec.contractSize} units/lot convention; broker specs may vary), which conflicts with visible chart P/L (${observedPnl >= 0 ? "+" : ""}${observedPnl.toFixed(2)} ${ccyLabel}). Please confirm only: ${affectedFields.join(" and ")}.`,
  };
}

/** Re-runs deterministic numeric checks across a `ChartPositionDetectionResult` (e.g., after live FX lookup). */
export function reverifyChartPositionDetection(
  detection: ChartPositionDetectionResult,
  opts?: {
    market?: string | null;
    fxRateByPair?: Record<string, number>;
  },
): ChartPositionDetectionResult {
  const positions = detection.positions.map((pos) => {
    const spec = resolveVerifiedInstrumentSpec(pos.instrument, opts?.market);
    const pnlCcy = pos.floating_pnl_currency?.trim().toUpperCase() || spec.quote;
    const fxKey = spec.quote && pnlCcy ? `${spec.quote}:${pnlCcy}` : "";
    const rate = fxKey ? opts?.fxRateByPair?.[fxKey] ?? null : null;
    return {
      ...pos,
      numeric_verification: verifyChartPositionNumericConsistency(pos, {
        market: opts?.market,
        quoteToPnlRate: rate,
      }),
    };
  });
  return {
    ...detection,
    positions,
  };
}

export function summarizeNumericConfirmationPrompt(
  positions: readonly DetectedPositionItem[],
): string | null {
  const msgs = positions
    .map((p) => p.numeric_verification)
    .filter(
      (nv): nv is PositionNumericVerification =>
        Boolean(nv && (nv.status === "inconsistent" || nv.status === "unverified_missing_fields") && nv.message),
    )
    .map((nv) => nv.message!);
  return msgs.length > 0 ? msgs[0]! : null;
}

/**
 * Parses focused vision extraction output (from `detectChartMeta` or the
 * server-side extraction fallback) into a verified `ChartPositionDetectionResult`.
 * Never interprets `unknown` / failed extraction as `"none"`.
 */
export function parseChartPositionExtraction(
  raw: Record<string, any> | null | undefined,
  opts?: {
    fallbackPair?: string | null;
    source?: ChartPositionDetectionResult["source"];
    imageSha256?: string | null;
    verified?: boolean;
  },
): ChartPositionDetectionResult {
  const source = opts?.source ?? "chart_meta";
  if (!raw || typeof raw !== "object") {
    return {
      status: "unknown",
      source: "unavailable",
      positions: [],
      current_price: null,
      ignored_pending_orders: [],
      ignored_historical_markers: [],
      reason: "Automatic chart position check did not complete.",
      clarification_needed: false,
      verified: Boolean(opts?.verified),
      image_sha256: opts?.imageSha256 ?? null,
    };
  }

  const rawStatus = String(raw.position_status ?? raw.status ?? "").trim().toLowerCase();
  const topCurrentPrice = positiveNumOrNull(
    raw.chart_current_price ?? raw.current_price ?? raw.live_price,
  );
  const rawList: any[] = Array.isArray(raw.positions)
    ? raw.positions
    : raw.detected_position && typeof raw.detected_position === "object"
      ? [raw.detected_position]
      : [];

  const positions: DetectedPositionItem[] = [];
  const ignoredPending: string[] = Array.isArray(raw.ignored_pending_orders)
    ? raw.ignored_pending_orders.map((v) => String(v ?? "").trim()).filter(Boolean)
    : [];
  const ignoredHistorical: string[] = Array.isArray(raw.ignored_historical_markers)
    ? raw.ignored_historical_markers.map((v) => String(v ?? "").trim()).filter(Boolean)
    : [];
  if (Array.isArray(raw.ignored_markers)) {
    for (const marker of raw.ignored_markers) {
      if (!marker) continue;
      if (typeof marker === "string") {
        const s = marker.trim();
        if (!s) continue;
        if (HISTORICAL_MARKER_RE.test(s)) ignoredHistorical.push(s);
        else if (PENDING_MARKER_RE.test(s)) ignoredPending.push(s);
      } else if (typeof marker === "object") {
        const kind = String((marker as any).kind ?? (marker as any).type ?? "").toLowerCase();
        const desc = String((marker as any).description ?? (marker as any).label ?? "").trim();
        if (!desc) continue;
        if (kind.includes("hist") || kind.includes("closed") || HISTORICAL_MARKER_RE.test(desc)) {
          ignoredHistorical.push(desc);
        } else if (kind.includes("pend") || kind.includes("limit") || kind.includes("stop") || PENDING_MARKER_RE.test(desc)) {
          ignoredPending.push(desc);
        }
      }
    }
  }

  for (const cand of rawList) {
    if (!cand || typeof cand !== "object") continue;
    const norm = normalizeCandidateItem(cand as Record<string, any>, opts?.fallbackPair, topCurrentPrice);
    if (norm.kind === "pending_ignored" && norm.ignoredLabel) {
      ignoredPending.push(norm.ignoredLabel);
    } else if (norm.kind === "historical_ignored" && norm.ignoredLabel) {
      ignoredHistorical.push(norm.ignoredLabel);
    } else if ((norm.kind === "confirmed" || norm.kind === "suspected") && norm.item) {
      positions.push(norm.item);
    }
  }

  const hasConfirmed = positions.some((p) => p.status === "confirmed");
  const hasSuspected =
    positions.some((p) => p.status === "suspected") ||
    rawStatus === "suspected" ||
    rawStatus === "uncertain";

  let status: ChartDetectionStatus;
  if (hasConfirmed && !hasSuspected) {
    status = "confirmed";
  } else if (hasConfirmed || hasSuspected) {
    status = positions.length > 0 || rawStatus === "suspected" || rawStatus === "uncertain"
      ? hasConfirmed
        ? "confirmed"
        : "suspected"
      : "suspected";
  } else if (rawStatus === "unknown" || rawStatus === "unavailable") {
    status = "unknown";
  } else if (rawStatus === "none" || "positions" in raw || "position_status" in raw) {
    status = "none";
  } else {
    status = "unknown";
  }

  const reason =
    typeof raw.position_reason === "string" && raw.position_reason.trim()
      ? raw.position_reason.trim()
      : typeof raw.reason === "string" && raw.reason.trim()
        ? raw.reason.trim()
        : positions.find((p) => p.reason)?.reason ?? null;

  return {
    status,
    source: status === "unknown" ? "unavailable" : source,
    positions,
    current_price: topCurrentPrice ?? positions[0]?.current_price ?? null,
    ignored_pending_orders: Array.from(new Set(ignoredPending)),
    ignored_historical_markers: Array.from(new Set(ignoredHistorical)),
    reason,
    clarification_needed: status === "suspected" || status === "unknown",
    verified: Boolean(opts?.verified),
    image_sha256: opts?.imageSha256 ?? null,
  };
}

function summarizeDetectedItems(
  positions: DetectedPositionItem[],
  pairLabel: string | null,
): string {
  return positions
    .slice(0, 3)
    .map((p) => {
      const parts = [p.direction ?? "position"];
      if (p.lot_size != null) parts.push(`${p.lot_size} lots`);
      if (p.entry != null) parts.push(`@ ${p.entry}`);
      if (p.sl != null) parts.push(`SL ${p.sl}`);
      if (p.tp != null) parts.push(`TP ${p.tp}`);
      if (p.floating_pnl != null) {
        const sign = p.floating_pnl >= 0 ? "+" : "";
        parts.push(`(${sign}${p.floating_pnl} ${p.floating_pnl_currency ?? "USD"})`);
      }
      return parts.join(" ");
    })
    .join("; ") + (positions.length > 3 ? `; +${positions.length - 3} more on ${pairLabel || "chart"}` : "");
}

function buildConfirmedAdvisoryMessage(
  positions: DetectedPositionItem[],
  pair: string | null,
): string {
  const first = positions[0];
  const pairLabel = first?.instrument || pair || "this instrument";
  const numericNote = summarizeNumericConfirmationPrompt(positions);
  if (positions.length === 1 && first) {
    const dirLabel = first.direction ?? "open position";
    const parts: string[] = [];
    if (first.lot_size != null) parts.push(`${first.lot_size} lots`);
    if (first.entry != null) parts.push(`at ${first.entry}`);
    const detail = parts.length > 0 ? ` (${parts.join(" ")})` : "";
    const base = `You already hold a ${dirLabel} on ${pairLabel}${detail}. Use 'I'm already in a trade' to manage your existing position, or switch to Additional Entry to evaluate adding another position explicitly.`;
    return numericNote ? `${base} Note: ${numericNote}` : base;
  }
  const base = `Detected ${positions.length} active open positions on ${pairLabel} (${summarizeDetectedItems(positions, pairLabel)}). Use 'I'm already in a trade' to manage them, or enable Additional Entry to evaluate adding another position explicitly.`;
  return numericNote ? `${base} Note: ${numericNote}` : base;
}

function buildSuspectedAdvisoryMessage(reason?: string | null): string {
  const detail = reason?.trim() ? ` (${reason.trim()})` : "";
  return `Possible platform position or order lines were spotted on the chart${detail}, but active trade details could not be verified clearly. Use 'I'm already in a trade' to manage any open position, or confirm/clarify exposure before acting.`;
}

function buildUnavailableAdvisoryMessage(): string {
  return "Automatic position check could not verify whether a live trade is visible on this screenshot. Confirm whether you hold an open position or retry with a clearer screenshot before acting.";
}

function extractEntryModelPositions(
  parsed: Record<string, any>,
  fallbackPair?: string | null,
): {
  positions: DetectedPositionItem[];
  suspected: boolean;
  pendingIgnored: boolean;
  historicalIgnored: boolean;
  reason: string | null;
} {
  const rawItems: any[] = [];
  if (Array.isArray(parsed.detected_positions)) {
    rawItems.push(...parsed.detected_positions);
  }
  const dp = parsed.detected_position;
  if (Array.isArray(dp)) rawItems.push(...dp);
  else if (dp && typeof dp === "object") rawItems.push(dp);
  if (Array.isArray(parsed.open_positions)) rawItems.push(...parsed.open_positions);
  else if (parsed.open_position && typeof parsed.open_position === "object") {
    rawItems.push(parsed.open_position);
  }

  const items: DetectedPositionItem[] = [];
  let pendingIgnored = false;
  let historicalIgnored = false;
  let suspected = false;
  let reason: string | null = null;

  for (const raw of rawItems) {
    if (!raw || typeof raw !== "object") continue;
    const norm = normalizeCandidateItem(raw as Record<string, any>, fallbackPair);
    if (norm.kind === "pending_ignored") pendingIgnored = true;
    else if (norm.kind === "historical_ignored") historicalIgnored = true;
    else if (norm.item) {
      if (norm.item.status === "suspected") suspected = true;
      if (norm.item.reason && !reason) reason = norm.item.reason;
      items.push(norm.item);
    }
  }

  const flagBlob = extractFlagStrings(parsed.flags).join(" | ");
  const hasConfirmedFlag =
    CONFIRMED_POSITION_FLAG_RE.test(flagBlob) || parsed.open_position_detected === true;
  const hasUncertainFlag = UNCERTAIN_POSITION_FLAG_RE.test(flagBlob);
  const noEntryHoldMatch =
    typeof parsed.no_entry_reason === "string"
      ? parsed.no_entry_reason.match(/you\s+already\s+hold\s+(?:an?\s+)?(buy|sell)\b/i)
      : null;

  if (items.length === 0 && (hasConfirmedFlag || noEntryHoldMatch) && !pendingIgnored && !historicalIgnored) {
    items.push({
      instrument: fallbackPair ? fallbackPair.toUpperCase() : null,
      direction: normDirection(noEntryHoldMatch?.[1]),
      entry: null,
      current_price: null,
      sl: null,
      tp: null,
      lot_size: null,
      floating_pnl: null,
      floating_pnl_currency: null,
      label: null,
      status: "confirmed",
      reason: null,
    });
  } else if (items.length === 0 && hasUncertainFlag && !pendingIgnored && !historicalIgnored) {
    suspected = true;
  }

  return { positions: items, suspected, pendingIgnored, historicalIgnored, reason };
}

/**
 * Merges server-verified chart position extraction (`detectChartMeta` / fallback
 * extractor) with any entry-model `detected_position` fields. Verified chart
 * extraction takes priority whenever available; `"unknown"` is never treated
 * as `"none"`.
 */
export function normalizeChartDetectedPosition(
  parsed: Record<string, any>,
  fallbackPair?: string | null,
  verifiedChartDetection?: ChartPositionDetectionResult | null,
): {
  primary: ChartDetectedPositionSummary;
  positions: DetectedPositionItem[];
  detectionStatus: ChartDetectionStatus;
} {
  const modelExtract = extractEntryModelPositions(parsed, fallbackPair);

  if (verifiedChartDetection && verifiedChartDetection.verified) {
    if (verifiedChartDetection.status === "confirmed" && verifiedChartDetection.positions.length > 0) {
      const positions = verifiedChartDetection.positions;
      const first = positions[0]!;
      return {
        detectionStatus: "confirmed",
        positions,
        primary: {
          ...first,
          source: verifiedChartDetection.source,
          pair: first.instrument ?? (fallbackPair ? fallbackPair.toUpperCase() : null),
          advisory_message: buildConfirmedAdvisoryMessage(positions, fallbackPair ?? first.instrument),
          clarification_needed: false,
          pending_order_marker_ignored: verifiedChartDetection.ignored_pending_orders.length > 0,
          historical_marker_ignored: verifiedChartDetection.ignored_historical_markers.length > 0,
          positions_count: positions.length,
        },
      };
    }
    if (verifiedChartDetection.status === "suspected") {
      const first = verifiedChartDetection.positions[0];
      const reason = verifiedChartDetection.reason ?? first?.reason ?? null;
      return {
        detectionStatus: "suspected",
        positions: verifiedChartDetection.positions,
        primary: {
          ...(first ?? emptyDetectedSummary(verifiedChartDetection.source)),
          status: "suspected",
          source: verifiedChartDetection.source,
          pair: first?.instrument ?? (fallbackPair ? fallbackPair.toUpperCase() : null),
          reason,
          advisory_message: buildSuspectedAdvisoryMessage(reason),
          clarification_needed: true,
          pending_order_marker_ignored: verifiedChartDetection.ignored_pending_orders.length > 0,
          historical_marker_ignored: verifiedChartDetection.ignored_historical_markers.length > 0,
          positions_count: verifiedChartDetection.positions.length,
        },
      };
    }
    if (verifiedChartDetection.status === "unknown") {
      return {
        detectionStatus: "unknown",
        positions: [],
        primary: {
          ...emptyDetectedSummary("unavailable"),
          status: "suspected",
          reason: verifiedChartDetection.reason ?? "Detection timed out or could not read chart markers.",
          advisory_message: buildUnavailableAdvisoryMessage(),
          clarification_needed: true,
        },
      };
    }
    // Verified "none" from focused extractor beats stale pending/historical guesses,
    // UNLESS the primary grading model explicitly reported a confirmed open position.
    if (modelExtract.positions.length === 0) {
      return {
        detectionStatus: "none",
        positions: [],
        primary: {
          ...emptyDetectedSummary(verifiedChartDetection.source),
          pending_order_marker_ignored:
            verifiedChartDetection.ignored_pending_orders.length > 0 || modelExtract.pendingIgnored,
          historical_marker_ignored:
            verifiedChartDetection.ignored_historical_markers.length > 0 || modelExtract.historicalIgnored,
        },
      };
    }
  }

  // Model-only fallback path (e.g. unit tests calling applyOpenPositionAwarenessContract directly)
  if (modelExtract.positions.length > 0 && !modelExtract.suspected) {
    const confirmedList = modelExtract.positions.filter((p) => p.status === "confirmed");
    if (confirmedList.length > 0) {
      const first = confirmedList[0]!;
      return {
        detectionStatus: "confirmed",
        positions: confirmedList,
        primary: {
          ...first,
          source: "entry_model",
          pair: first.instrument ?? (fallbackPair ? fallbackPair.toUpperCase() : null),
          advisory_message: buildConfirmedAdvisoryMessage(confirmedList, fallbackPair ?? first.instrument),
          clarification_needed: false,
          pending_order_marker_ignored: modelExtract.pendingIgnored,
          historical_marker_ignored: modelExtract.historicalIgnored,
          positions_count: confirmedList.length,
        },
      };
    }
  }

  if (modelExtract.suspected || modelExtract.positions.some((p) => p.status === "suspected")) {
    const first = modelExtract.positions[0];
    const reason = modelExtract.reason ?? first?.reason ?? null;
    return {
      detectionStatus: "suspected",
      positions: modelExtract.positions,
      primary: {
        ...(first ?? emptyDetectedSummary("entry_model")),
        status: "suspected",
        source: "entry_model",
        pair: first?.instrument ?? (fallbackPair ? fallbackPair.toUpperCase() : null),
        reason,
        advisory_message: buildSuspectedAdvisoryMessage(reason),
        clarification_needed: true,
        pending_order_marker_ignored: modelExtract.pendingIgnored,
        historical_marker_ignored: modelExtract.historicalIgnored,
        positions_count: modelExtract.positions.length,
      },
    };
  }

  return {
    detectionStatus: "none",
    positions: [],
    primary: {
      ...emptyDetectedSummary("none"),
      pending_order_marker_ignored: modelExtract.pendingIgnored,
      historical_marker_ignored: modelExtract.historicalIgnored,
    },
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

function cleanOppString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || /^(null|none|undefined|nan|n\/a|nil|—|-)$/i.test(text)) return null;
  return text;
}

export function buildMarketOpportunityAssessment(args: {
  parsed: Record<string, any>;
  pair: string;
  existingDirections: ("Buy" | "Sell")[];
}): MarketOpportunityAssessment {
  const rawBias = cleanOppString(args.parsed.trade_bias);
  const orderType =
    cleanOppString(args.parsed.pending_order_type) ||
    cleanOppString(args.parsed.entry_order_type) ||
    null;
  const score = positiveNumOrNull(args.parsed.score);
  const confidencePct = positiveNumOrNull(args.parsed.confidence_pct);
  const gatesPassed = signedNumOrNull(args.parsed.gates_passed);
  const gatesTotal =
    signedNumOrNull(args.parsed.gates_total) ??
    (args.parsed.gates && typeof args.parsed.gates === "object"
      ? Object.values(args.parsed.gates).filter((g) => g && typeof g === "object").length || null
      : null);

  // Preserve pre-computed market_opportunity on idempotent re-calls (e.g., reconcilePostNormalizationScanResult)
  const priorOpp = args.parsed.market_opportunity as Partial<MarketOpportunityAssessment> | undefined;
  const bias = cleanOppString(priorOpp?.bias) ?? rawBias;
  const preservedOrderType = cleanOppString(priorOpp?.order_type) ?? orderType;
  const preservedScore = priorOpp?.score ?? score;
  const preservedConf = priorOpp?.confidence_pct ?? confidencePct;
  const preservedGatesPassed = priorOpp?.gates_passed ?? gatesPassed;
  const preservedGatesTotal = priorOpp?.gates_total ?? gatesTotal;

  const oppDir = normDirection(bias ?? preservedOrderType);
  const dirs = Array.from(new Set(args.existingDirections));

  let alignment: MarketOpportunityAssessment["alignment"] = "neutral";
  let explanation: string;
  if (!oppDir) {
    alignment = "neutral";
    explanation = `Current chart structure on ${args.pair} does not show an actionable directional trigger (${bias ?? "WAIT"}).`;
  } else if (dirs.length === 0) {
    alignment = "unknown";
    explanation = `Market analysis indicates a ${oppDir} opportunity (${bias}${preservedGatesPassed != null && preservedGatesTotal != null ? `, ${preservedGatesPassed}/${preservedGatesTotal} gates` : ""}), while existing account exposure is unverified.`;
  } else if (dirs.length > 1) {
    alignment = "mixed";
    explanation = `Market analysis favors ${oppDir}, which aligns with one existing trade and conflicts with the opposing open position on ${args.pair}.`;
  } else if (dirs[0] === oppDir) {
    alignment = "aligned";
    explanation = `Market analysis favors ${oppDir}${preservedGatesPassed != null && preservedGatesTotal != null ? ` (${preservedGatesPassed}/${preservedGatesTotal} gates)` : ""}, aligning with your existing ${dirs[0]} position — executing another order adds same-direction stacking risk.`;
  } else {
    alignment = "conflicting";
    explanation = `Market analysis favors ${oppDir}${preservedGatesPassed != null && preservedGatesTotal != null ? ` (${preservedGatesPassed}/${preservedGatesTotal} gates)` : ""}, which CONFLICTS with your open ${dirs[0]} position (opposite direction / hedging exposure).`;
  }

  return {
    bias,
    order_type: preservedOrderType,
    score: preservedScore,
    confidence_pct: preservedConf,
    gates_passed: preservedGatesPassed,
    gates_total: preservedGatesTotal,
    alignment,
    alignment_explanation: explanation,
  };
}

export function buildAdditionalEntryExposureContext(args: {
  pair: string;
  userPositions?: readonly OpenPosition[] | null;
  chartPositions?: readonly DetectedPositionItem[] | null;
  intendedDirection?: "Buy" | "Sell" | null;
}): AdditionalEntryExposureContext {
  type CombinedPos = { direction: "Buy" | "Sell"; lot_size: number | null; sl: number | null; fromUser: boolean };
  const verifiedList: CombinedPos[] = [];
  let hasUser = false;
  let hasChart = false;

  for (const pos of args.userPositions ?? []) {
    if (!pos) continue;
    hasUser = true;
    verifiedList.push({
      direction: pos.direction,
      lot_size: typeof pos.lot_size === "number" && Number.isFinite(pos.lot_size) ? pos.lot_size : null,
      sl: typeof pos.sl === "number" && Number.isFinite(pos.sl) ? pos.sl : null,
      fromUser: true,
    });
  }

  for (const cp of args.chartPositions ?? []) {
    if (!cp || cp.status !== "confirmed" || !cp.direction) continue;
    // Deduplicate against user-supplied position if already represented cleanly
    const dup = verifiedList.some(
      (u) =>
        u.direction === cp.direction &&
        ((cp.lot_size == null && u.lot_size == null) || cp.lot_size === u.lot_size),
    );
    if (!dup) {
      hasChart = true;
      verifiedList.push({
        direction: cp.direction,
        lot_size: cp.lot_size,
        sl: cp.sl,
        fromUser: false,
      });
    }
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

  const chartNumericUnverified = (args.chartPositions ?? []).some(
    (c) =>
      c.status === "confirmed" &&
      (c.numeric_verification?.status === "inconsistent" ||
        c.numeric_verification?.status === "unverified_missing_fields" ||
        (c.numeric_verification?.uncertain_fields?.length ?? 0) > 0),
  );
  const hasVerifiedSufficientContext = hasUser
    ? true
    : !chartNumericUnverified &&
      verifiedList.some(
        (p) =>
          p.lot_size != null ||
          (args.chartPositions?.some((c) => c.status === "confirmed" && c.entry != null) ?? false),
      );

  const exposureSource: AdditionalEntryExposureContext["exposure_source"] =
    hasUser && hasChart
      ? "combined"
      : hasUser
        ? "user_supplied"
        : hasChart && hasVerifiedSufficientContext
          ? "chart_verified"
          : "unverified";

  let exposureSummary: string;
  if (verifiedList.length === 0 || !hasVerifiedSufficientContext) {
    const numericConflictMsg = !hasUser
      ? summarizeNumericConfirmationPrompt(args.chartPositions ?? [])
      : null;
    exposureSummary = numericConflictMsg
      ? `Additional entry execution is withheld pending numeric confirmation: ${numericConflictMsg} ${ACCOUNT_SCOPE_DISCLAIMER}`
      : "Additional entry cannot be authorized without verified open-position context (enter or confirm your live position details first). Chart-visible markers alone do not represent your entire broker account.";
  } else {
    const lotText = totalLots != null ? ` totalling ${totalLots} lots` : "";
    const parts = [
      `Verified ${args.pair} open exposure: ${verifiedList.length} ${directions.join("/")} position(s)${lotText}.`,
    ];
    if (sameDirection) {
      parts.push("Aligns in direction — adding another position increases same-side stacking risk.");
    }
    if (oppositeDirection) {
      parts.push("Conflicts in direction with an existing position (hedging / prop-firm rules may apply).");
    }
    if (hasUnprotected) {
      parts.push("At least one existing position has no verified SL.");
    }
    parts.push(ACCOUNT_SCOPE_DISCLAIMER);
    exposureSummary = parts.join(" ");
  }

  return {
    existing_positions_count: verifiedList.length,
    directions,
    total_open_lots: totalLots,
    same_direction_stacking: sameDirection,
    opposite_direction_conflict: oppositeDirection,
    has_unprotected_position: hasUnprotected,
    has_verified_position_context: hasVerifiedSufficientContext,
    exposure_source: exposureSource,
    exposure_summary: exposureSummary,
    account_scope_note: ACCOUNT_SCOPE_DISCLAIMER,
  };
}

/**
 * Normalizes `total_open_positions_context` so failed detection (`unknown`) or
 * omitted input never displays "No positions provided." as if zero trades exist.
 */
export function sanitizeUnknownBrokerPositionsContext(
  raw: unknown,
  opts: {
    openPositionsProvided: boolean;
    detectedPosition?: ChartDetectedPositionSummary | null;
    detectionStatus?: ChartDetectionStatus;
  },
): string | null | undefined {
  const det = opts.detectedPosition;
  const status = opts.detectionStatus ?? (det?.status ?? "none");
  if (status === "confirmed" && det) {
    const countLabel = det.positions_count > 1 ? `${det.positions_count} open positions` : `${det.direction ?? "open"}${det.lot_size != null ? ` ${det.lot_size} lots` : ""} position`;
    return `Chart shows ${countLabel} (broker account not connected — ${ACCOUNT_SCOPE_DISCLAIMER})`;
  }
  if (status === "suspected") {
    return `Possible open position markers spotted on chart requiring clarification (broker account not connected — ${ACCOUNT_SCOPE_DISCLAIMER})`;
  }
  if (status === "unknown") {
    return `Open position check unavailable for this screenshot; open broker exposure is unverified (${ACCOUNT_SCOPE_DISCLAIMER})`;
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
 * Enforces automatic chart-position awareness & Master Prompt v39.0 POSITION
 * MARKER PRIORITY while keeping Market Opportunity Assessment separate from
 * Execution Authorization and preventing unverified additional-entry execution.
 */
export function applyOpenPositionAwarenessContract<T extends Record<string, any>>(
  parsed: T,
  ctx: {
    isBinary?: boolean;
    isManagement?: boolean;
    requestContext: RequestContext;
    pair: string;
    userPositions?: readonly OpenPosition[] | null;
    verifiedChartDetection?: ChartPositionDetectionResult | null;
  },
): {
  result: T;
  detectedPosition: ChartDetectedPositionSummary;
  detectedPositions: DetectedPositionItem[];
  detectionStatus: ChartDetectionStatus;
  enforcedOpenPositionWait: boolean;
  additionalEntryContext: AdditionalEntryExposureContext | null;
} {
  const out: Record<string, any> = parsed;
  if (ctx.isBinary || ctx.isManagement) {
    return {
      result: out as T,
      detectedPosition: emptyDetectedSummary(),
      detectedPositions: [],
      detectionStatus: "none",
      enforcedOpenPositionWait: false,
      additionalEntryContext: null,
    };
  }

  out.request_context = ctx.requestContext;
  const norm = normalizeChartDetectedPosition(out, ctx.pair, ctx.verifiedChartDetection);
  const { primary, positions, detectionStatus } = norm;
  out.chart_detection_status = detectionStatus;

  const existingDirs: ("Buy" | "Sell")[] = [];
  for (const up of ctx.userPositions ?? []) {
    if (up?.direction) existingDirs.push(up.direction);
  }
  for (const cp of positions) {
    if (cp.status === "confirmed" && cp.direction) existingDirs.push(cp.direction);
  }

  const marketOpportunity = buildMarketOpportunityAssessment({
    parsed: out,
    pair: ctx.pair,
    existingDirections: existingDirs,
  });
  out.market_opportunity = marketOpportunity;

  // Clean false flags when verified as resting pending / historical only
  if (detectionStatus === "none" && (primary.pending_order_marker_ignored || primary.historical_marker_ignored)) {
    out.flags = removeFlagsMatching(
      out.flags,
      /^(?:open_position_detected|open_position_uncertain|suspected_open_position|position_detection_unavailable)$/i,
    );
    out.open_position_detected = false;
    out.detected_position = null;
    out.detected_positions = [];
  }

  // Case 1: Uncertain / suspected chart recognition OR failed/unavailable detection
  if (detectionStatus === "suspected" || detectionStatus === "unknown") {
    const hasExplicitUserClarification =
      ctx.requestContext === "additional_entry" && (ctx.userPositions?.length ?? 0) > 0;
    if (!hasExplicitUserClarification) {
      clearOrderFieldsOnAdvisory(out);
      out.trade_bias = "WAIT";
      out.execution_authorization = "wait";
      if (out.rationale && typeof out.rationale === "object") out.rationale.verdict = "WAIT";
      if (out.confidence && typeof out.confidence === "object") out.confidence.verdict = "WAIT";
      out.execution_authorized = false;
      out.execution_status = "clarification_required";
      out.open_position_detected = false;
      out.detected_position = detectionStatus === "suspected" ? primary : null;
      out.detected_positions = positions;
      out.no_entry_reason = primary.advisory_message ?? buildUnavailableAdvisoryMessage();
      out.flags = addFlag(
        removeFlagsMatching(out.flags, CONFIRMED_POSITION_FLAG_RE),
        detectionStatus === "suspected" ? "open_position_uncertain" : "position_detection_unavailable",
      );
      out.total_open_positions_context = sanitizeUnknownBrokerPositionsContext(
        out.total_open_positions_context,
        {
          openPositionsProvided: Boolean(ctx.userPositions?.length),
          detectedPosition: primary,
          detectionStatus,
        },
      );
      return {
        result: out as T,
        detectedPosition: primary,
        detectedPositions: positions,
        detectionStatus,
        enforcedOpenPositionWait: true,
        additionalEntryContext: null,
      };
    }
  }

  // Case 2: Confirmed open position(s) visible on chart during new_entry
  if (ctx.requestContext !== "additional_entry" && detectionStatus === "confirmed") {
    clearOrderFieldsOnAdvisory(out);
    out.trade_bias = "WAIT";
    out.execution_authorization = "wait";
    if (out.rationale && typeof out.rationale === "object") out.rationale.verdict = "WAIT";
    if (out.confidence && typeof out.confidence === "object") out.confidence.verdict = "WAIT";

    out.execution_authorized = false;
    out.execution_status = "existing_position_hold";
    out.open_position_detected = true;
    out.detected_position = primary;
    out.detected_positions = positions;
    out.no_entry_reason = primary.advisory_message;
    out.flags = addFlag(
      removeFlagsMatching(out.flags, UNCERTAIN_POSITION_FLAG_RE),
      "open_position_detected",
    );
    out.total_open_positions_context = sanitizeUnknownBrokerPositionsContext(
      out.total_open_positions_context,
      {
        openPositionsProvided: Boolean(ctx.userPositions?.length),
        detectedPosition: primary,
        detectionStatus: "confirmed",
      },
    );

    return {
      result: out as T,
      detectedPosition: primary,
      detectedPositions: positions,
      detectionStatus: "confirmed",
      enforcedOpenPositionWait: true,
      additionalEntryContext: null,
    };
  }

  // Case 3: Explicit Additional Entry
  if (ctx.requestContext === "additional_entry") {
    const dir = normDirection(marketOpportunity.bias ?? out.pending_order_type);
    const additionalEntryContext = buildAdditionalEntryExposureContext({
      pair: ctx.pair,
      userPositions: ctx.userPositions,
      chartPositions: positions,
      intendedDirection: dir,
    });
    out.additional_entry_context = additionalEntryContext;
    out.detected_position = detectionStatus !== "none" ? primary : null;
    out.detected_positions = positions;
    out.open_position_detected = false;

    // Require sufficient verified exposure context before presenting actionable additional-entry instructions
    if (!additionalEntryContext.has_verified_position_context) {
      clearOrderFieldsOnAdvisory(out);
      out.trade_bias = "WAIT";
      out.execution_authorization = "wait";
      if (out.rationale && typeof out.rationale === "object") out.rationale.verdict = "WAIT";
      if (out.confidence && typeof out.confidence === "object") out.confidence.verdict = "WAIT";
      out.execution_authorized = false;
      out.execution_status = "additional_entry_unverified_exposure";
      out.no_entry_reason = additionalEntryContext.exposure_summary;
      out.flags = addFlag(
        removeFlagsMatching(out.flags, CONFIRMED_POSITION_FLAG_RE),
        "additional_entry_unverified_exposure",
      );
      out.total_open_positions_context = sanitizeUnknownBrokerPositionsContext(
        out.total_open_positions_context,
        {
          openPositionsProvided: Boolean(ctx.userPositions?.length),
          detectedPosition: primary,
          detectionStatus,
        },
      );
      return {
        result: out as T,
        detectedPosition: primary,
        detectedPositions: positions,
        detectionStatus,
        enforcedOpenPositionWait: true,
        additionalEntryContext,
      };
    }

    out.execution_authorized = true;
    out.execution_status = "additional_entry_authorized";
    out.flags = addFlag(
      removeFlagsMatching(out.flags, CONFIRMED_POSITION_FLAG_RE),
      "additional_entry_requested",
    );
    out.total_open_positions_context = sanitizeUnknownBrokerPositionsContext(
      out.total_open_positions_context,
      {
        openPositionsProvided: Boolean(ctx.userPositions?.length) || positions.length > 0,
        detectedPosition: primary,
        detectionStatus,
      },
    );
    return {
      result: out as T,
      detectedPosition: primary,
      detectedPositions: positions,
      detectionStatus,
      enforcedOpenPositionWait: false,
      additionalEntryContext,
    };
  }

  // Case 4: Verified clean chart (new_entry, detectionStatus === "none")
  out.open_position_detected = false;
  out.detected_position = null;
  out.detected_positions = [];
  out.execution_authorized = true;
  out.execution_status = "standard_entry";
  out.total_open_positions_context = sanitizeUnknownBrokerPositionsContext(
    out.total_open_positions_context,
    {
      openPositionsProvided: Boolean(ctx.userPositions?.length),
      detectedPosition: primary,
      detectionStatus: "none",
    },
  );

  return {
    result: out as T,
    detectedPosition: primary,
    detectedPositions: positions,
    detectionStatus: "none",
    enforcedOpenPositionWait: false,
    additionalEntryContext: null,
  };
}

/**
 * True when a scan result represents an existing-position advisory, uncertain/
 * unavailable detection hold, or unverified additional-entry setup that must
 * remain private and never be published as an executable community setup.
 */
export function isOpenPositionAdvisoryResult(data: Record<string, any> | null | undefined): boolean {
  if (!data || typeof data !== "object") return false;
  if (data.open_position_detected === true) return true;
  if (data.execution_authorized === false) return true;

  const execStatus = String(data.execution_status ?? "").trim();
  if (
    execStatus === "existing_position_hold" ||
    execStatus === "clarification_required" ||
    execStatus === "additional_entry_unverified_exposure"
  ) {
    return true;
  }

  const audit =
    data.scan_audit && typeof data.scan_audit === "object"
      ? (data.scan_audit as Record<string, any>)
      : null;
  if (
    audit?.open_position_detected === true ||
    audit?.execution_authorized === false ||
    audit?.chart_detection_status === "suspected" ||
    audit?.chart_detection_status === "unknown"
  ) {
    return true;
  }
  if (
    audit?.request_context === "additional_entry" &&
    audit?.additional_entry_exposure_verified === false
  ) {
    return true;
  }

  const addCtx =
    data.additional_entry_context && typeof data.additional_entry_context === "object"
      ? (data.additional_entry_context as Record<string, any>)
      : null;
  if (data.request_context === "additional_entry" && addCtx && addCtx.has_verified_position_context === false) {
    return true;
  }

  const dp =
    data.detected_position && typeof data.detected_position === "object" && !Array.isArray(data.detected_position)
      ? (data.detected_position as Record<string, any>)
      : null;
  if (dp && (dp.status === "confirmed" || dp.status === "suspected") && data.request_context !== "additional_entry") {
    return true;
  }

  const flagBlob = extractFlagStrings(data.flags).join(" | ");
  if (UNCERTAIN_POSITION_FLAG_RE.test(flagBlob) || /\badditional_entry_unverified_exposure\b/i.test(flagBlob)) {
    return true;
  }
  if (CONFIRMED_POSITION_FLAG_RE.test(flagBlob) && data.request_context !== "additional_entry") {
    return true;
  }
  return false;
}

/** Converts detected chart positions into pre-filled Trade Management / Additional Entry drafts. */
export function toPrefilledPositionDraft(
  detected: Partial<DetectedPositionItem> | null | undefined,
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
