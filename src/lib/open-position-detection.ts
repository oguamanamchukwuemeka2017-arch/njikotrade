import {
  isCryptoSymbol,
  normalizePair,
  pairCurrencies,
  type OpenPosition,
} from "@/lib/scan-shared";
import { timeframeMinutes } from "@/lib/scan-timers";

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

export type ExposureTimingClassification =
  | "sequential_after_stop"
  | "simultaneous_same_direction"
  | "opposing_direction"
  | "unverified_incomplete";

export type CombinedPositionBreakdown = {
  direction: "Buy" | "Sell";
  entry: number | null;
  sl: number | null;
  lot_size: number | null;
  floating_pnl: number | null;
  floating_pnl_currency: string | null;
  nominal_entry_risk: number | null;
  locked_profit_at_sl: number | null;
  remaining_adverse_risk: number | null;
  has_stop_loss: boolean;
  stop_beyond_breakeven: boolean;
  risk_status: "verified" | "missing_sl" | "missing_fields" | "unknown_contract" | "currency_mismatch";
};

export type CombinedExposureMetrics = {
  pair: string;
  contract_size: number | null;
  contract_spec_source: "standard_metal" | "standard_spot_fx" | "unknown_cfd_spec";
  contract_assumption_note: string;
  risk_currency: string | null;
  account_currency: string | null;
  account_balance: number | null;
  account_equity: number | null;
  configured_risk_per_trade_pct: number | null;
  positions: CombinedPositionBreakdown[];
  existing_nominal_risk: number | null;
  existing_floating_pnl: number | null;
  remaining_adverse_risk: number | null;
  additional_planned_risk: number | null;
  potential_simultaneous_risk: number | null;
  potential_cumulative_loss: number | null;
  existing_nominal_risk_pct: number | null;
  additional_planned_risk_pct: number | null;
  potential_cumulative_risk_pct: number | null;
  remaining_forward_risk_on_equity_pct: number | null;
  timing_classification: ExposureTimingClassification;
  pending_order_overlap: boolean;
  sequential_condition_note: string | null;
  account_hedging_mode?: "hedging" | "netting";
  hedging_netting_note?: string | null;
  correlated_exposure_note?: string | null;
  prop_daily_dd_remaining_pct?: number | null;
  prop_overall_dd_remaining_pct?: number | null;
  combined_risk_exceeds_prop_dd?: boolean;
  margin_note?: string | null;
  profit_to_account_rate_used?: number | null;
  stop_risk_complete: boolean;
  calculations_unavailable_reasons: string[];
  risk_scope_distinction_note: string;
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
  combined_exposure?: CombinedExposureMetrics | null;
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

  // Never interpret a failed/unavailable server or client check ("unknown") as confirmed "none".
  if (
    verifiedChartDetection &&
    verifiedChartDetection.status === "unknown" &&
    modelExtract.positions.length === 0 &&
    !modelExtract.suspected
  ) {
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

  const oppDir = normDirection(bias) ?? normDirection(preservedOrderType);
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

type MergedExistingPosition = {
  direction: "Buy" | "Sell";
  entry: number | null;
  sl: number | null;
  tp: number | null;
  lot_size: number | null;
  current_price: number | null;
  floating_pnl: number | null;
  floating_pnl_currency: string | null;
  fromUser: boolean;
};

/** Deduplicates manual and confirmed chart positions without double-counting floating P/L. */
function mergeExistingPositions(
  userPositions?: readonly OpenPosition[] | null,
  chartPositions?: readonly DetectedPositionItem[] | null,
  spreadTolerancePrice = 5,
): { merged: MergedExistingPosition[]; hasUser: boolean; hasChart: boolean } {
  const merged: MergedExistingPosition[] = [];
  const claimedChartIndices = new Set<number>();
  let hasUser = false;
  let hasChart = false;

  const confirmedChart = (chartPositions ?? []).filter(
    (cp): cp is DetectedPositionItem & { direction: "Buy" | "Sell" } =>
      Boolean(cp && cp.status === "confirmed" && cp.direction),
  );

  for (const pos of userPositions ?? []) {
    if (!pos) continue;
    hasUser = true;
    const uEntry = typeof pos.entry === "number" && Number.isFinite(pos.entry) ? pos.entry : null;
    const uLot = typeof pos.lot_size === "number" && Number.isFinite(pos.lot_size) ? pos.lot_size : null;
    const uSl = typeof pos.sl === "number" && Number.isFinite(pos.sl) ? pos.sl : null;

    let matchedIdx = -1;
    for (let i = 0; i < confirmedChart.length; i++) {
      if (claimedChartIndices.has(i)) continue;
      const cp = confirmedChart[i];
      if (cp.direction !== pos.direction) continue;
      const lotMatch =
        (cp.lot_size == null && uLot == null) ||
        (cp.lot_size != null && uLot != null && Math.abs(cp.lot_size - uLot) < 1e-6);
      if (!lotMatch) continue;
      const entryTol = Math.max(spreadTolerancePrice * 10, uEntry ? uEntry * 0.002 : 0);
      const entryMatch =
        uEntry == null || cp.entry == null || Math.abs(uEntry - cp.entry) <= entryTol;
      if (entryMatch) {
        matchedIdx = i;
        break;
      }
    }

    const cp = matchedIdx >= 0 ? confirmedChart[matchedIdx] : null;
    if (matchedIdx >= 0) claimedChartIndices.add(matchedIdx);

    merged.push({
      direction: pos.direction,
      entry: uEntry ?? cp?.entry ?? null,
      sl: uSl ?? cp?.sl ?? null,
      tp: positiveNumOrNull(pos.tp) ?? cp?.tp ?? null,
      lot_size: uLot ?? cp?.lot_size ?? null,
      current_price: cp?.current_price ?? null,
      floating_pnl: cp?.floating_pnl ?? null,
      floating_pnl_currency: cp?.floating_pnl_currency ?? null,
      fromUser: true,
    });
  }

  for (let i = 0; i < confirmedChart.length; i++) {
    if (claimedChartIndices.has(i)) continue;
    const cp = confirmedChart[i];
    hasChart = true;
    merged.push({
      direction: cp.direction,
      entry: cp.entry,
      sl: cp.sl,
      tp: cp.tp,
      lot_size: cp.lot_size,
      current_price: cp.current_price,
      floating_pnl: cp.floating_pnl,
      floating_pnl_currency: cp.floating_pnl_currency,
      fromUser: false,
    });
  }

  return { merged, hasUser, hasChart };
}

function classifySequentialVsSimultaneous(args: {
  positions: readonly MergedExistingPosition[];
  proposedDirection: "Buy" | "Sell" | null;
  proposedOrderType?: string | null;
  proposedEntry?: number | null;
  hasVerifiedContext: boolean;
}): {
  timingClassification: ExposureTimingClassification;
  pendingOverlap: boolean;
  note: string;
} {
  if (!args.hasVerifiedContext || args.positions.length === 0) {
    return {
      timingClassification: "unverified_incomplete",
      pendingOverlap: false,
      note: "Existing open exposure is incomplete or unverified, so combined risk timing cannot be confirmed.",
    };
  }

  const dirs = new Set(args.positions.map((p) => p.direction));
  const orderType = (args.proposedOrderType ?? "").trim().toUpperCase();
  const isLimit = /\bLIMIT\b/.test(orderType);
  const propEntry =
    typeof args.proposedEntry === "number" && Number.isFinite(args.proposedEntry) && args.proposedEntry > 0
      ? args.proposedEntry
      : null;

  if (args.proposedDirection && dirs.has(args.proposedDirection === "Buy" ? "Sell" : "Buy")) {
    return {
      timingClassification: "opposing_direction",
      pendingOverlap: true,
      note: "Opposing-direction exposure: opposite positions do NOT eliminate risk — whipsaw, spread widening, or hedging/prop-firm restrictions can cause combined losses.",
    };
  }

  if (args.proposedDirection && dirs.has(args.proposedDirection)) {
    const sameSide = args.positions.filter((p) => p.direction === args.proposedDirection);
    const missingSl = sameSide.some((p) => p.sl == null);
    if (missingSl) {
      return {
        timingClassification: "simultaneous_same_direction",
        pendingOverlap: true,
        note: "Simultaneous same-direction risk: at least one existing position lacks a verified stop loss, so sequential stop-out cannot be assumed.",
      };
    }

    if (isLimit && propEntry != null) {
      if (args.proposedDirection === "Buy") {
        const lowestBuySl = Math.min(...sameSide.map((p) => p.sl!));
        if (propEntry < lowestBuySl) {
          return {
            timingClassification: "sequential_after_stop",
            pendingOverlap: false,
            note: `Potentially sequential under orderly execution: proposed BUY LIMIT (${propEntry}) sits below existing Buy stop loss (${lowestBuySl}), so normal stop execution would close the existing trade first. Gaps or slippage can still fill both simultaneously.`,
          };
        }
        return {
          timingClassification: "simultaneous_same_direction",
          pendingOverlap: true,
          note: `Overlaps existing open range: proposed BUY LIMIT (${propEntry}) is at or above existing Buy stop loss (${lowestBuySl}), so both Buy positions can remain open simultaneously.`,
        };
      }

      const highestSellSl = Math.max(...sameSide.map((p) => p.sl!));
      if (propEntry > highestSellSl) {
        return {
          timingClassification: "sequential_after_stop",
          pendingOverlap: false,
          note: `Potentially sequential under orderly execution: proposed SELL LIMIT (${propEntry}) sits above existing Sell stop loss (${highestSellSl}), so normal stop execution would close the existing trade first. Gaps or slippage can still fill both simultaneously.`,
        };
      }
      return {
        timingClassification: "simultaneous_same_direction",
        pendingOverlap: true,
        note: `Overlaps existing open range: proposed SELL LIMIT (${propEntry}) is at or below existing Sell stop loss (${highestSellSl}), so both Sell positions can remain open simultaneously.`,
      };
    }

    return {
      timingClassification: "simultaneous_same_direction",
      pendingOverlap: true,
      note: "Same-direction simultaneous stacking: proposed trade can be active while existing same-side position remains open.",
    };
  }

  return {
    timingClassification: "unverified_incomplete",
    pendingOverlap: false,
    note: "Direction or entry price of the proposed order is incomplete.",
  };
}

/**
 * Computes deterministic existing, additional, simultaneous, and sequential exposure
 * metrics using verified standard instrument specs without changing position sizing math.
 */
export function computeCombinedExposureMetrics(args: {
  pair: string;
  market?: string | null;
  userPositions?: readonly OpenPosition[] | null;
  chartPositions?: readonly DetectedPositionItem[] | null;
  hasVerifiedPositionContext?: boolean;
  proposedDirection?: "Buy" | "Sell" | null;
  proposedOrderType?: string | null;
  proposedEntry?: number | null;
  proposedSl?: number | null;
  proposedLotSize?: number | null;
  proposedPlannedCashRisk?: number | null;
  accountBalance?: number | null;
  accountCurrency?: string | null;
  configuredRiskPerTradePct?: number | null;
  accountHedgingMode?: "hedging" | "netting";
  maxDailyDrawdownPct?: number | null;
  maxOverallDrawdownPct?: number | null;
  dailyDdRemainingPct?: number | null;
  overallDdRemainingPct?: number | null;
  accountLeverage?: number | null;
  profitToAccountRate?: number | null;
}): CombinedExposureMetrics {
  const spec = resolveVerifiedInstrumentSpec(args.pair, args.market);
  const { merged } = mergeExistingPositions(
    args.userPositions,
    args.chartPositions,
    spec.spreadTolerancePrice || 5,
  );

  const hasVerified = args.hasVerifiedPositionContext ?? merged.length > 0;
  const acctCcy =
    typeof args.accountCurrency === "string" && args.accountCurrency.trim()
      ? args.accountCurrency.trim().toUpperCase()
      : null;
  const balance =
    typeof args.accountBalance === "number" && Number.isFinite(args.accountBalance) && args.accountBalance > 0
      ? roundToDecimals(args.accountBalance, 2)
      : null;
  const cfgRiskPct =
    typeof args.configuredRiskPerTradePct === "number" &&
    Number.isFinite(args.configuredRiskPerTradePct) &&
    args.configuredRiskPerTradePct > 0
      ? roundToDecimals(args.configuredRiskPerTradePct, 2)
      : null;

  const unavailableReasons: string[] = [];
  const contractNote =
    spec.contractSize != null && spec.quote
      ? spec.specSource === "standard_metal"
        ? `Calculated under standard ${spec.contractSize}-unit ${spec.base ?? args.pair} contract assumptions (excluding commissions/swaps); broker specifications may vary.`
        : `Calculated under standard ${spec.contractSize.toLocaleString("en-US")}-unit spot FX contract assumptions (excluding commissions/swaps); broker specifications may vary.`
      : (spec.reason ??
          `Contract specifications for ${args.pair} vary by broker and are unverified — stop-based cash risk is reported as unknown.`);

  if (spec.contractSize == null || !spec.quote) {
    unavailableReasons.push(contractNote);
  }

  const timing = classifySequentialVsSimultaneous({
    positions: merged,
    proposedDirection: args.proposedDirection ?? null,
    proposedOrderType: args.proposedOrderType,
    proposedEntry: args.proposedEntry,
    hasVerifiedContext: Boolean(hasVerified),
  });

  const breakdown: CombinedPositionBreakdown[] = [];
  let sumNominal = 0;
  let allNominalKnown = merged.length > 0 && spec.contractSize != null && spec.quote != null;
  let sumFloating = 0;
  let allFloatingKnown = merged.length > 0 && spec.quote != null;
  let sumRemaining = 0;
  let allRemainingKnown = merged.length > 0 && spec.contractSize != null && spec.quote != null;
  let missingSlSeen = false;

  for (const pos of merged) {
    const hasSl = typeof pos.sl === "number" && Number.isFinite(pos.sl) && pos.sl > 0;
    if (!hasSl) missingSlSeen = true;

    if (spec.contractSize == null || !spec.quote) {
      breakdown.push({
        direction: pos.direction,
        entry: pos.entry,
        sl: pos.sl,
        lot_size: pos.lot_size,
        floating_pnl: pos.floating_pnl,
        floating_pnl_currency: pos.floating_pnl_currency,
        nominal_entry_risk: null,
        locked_profit_at_sl: null,
        remaining_adverse_risk: null,
        has_stop_loss: hasSl,
        stop_beyond_breakeven: false,
        risk_status: "unknown_contract",
      });
      allNominalKnown = false;
      allRemainingKnown = false;
      allFloatingKnown = false;
      continue;
    }

    const posFloatCcy = pos.floating_pnl_currency?.trim().toUpperCase() || spec.quote;
    if (pos.floating_pnl != null && Number.isFinite(pos.floating_pnl) && posFloatCcy === spec.quote) {
      sumFloating += pos.floating_pnl;
    } else {
      allFloatingKnown = false;
    }

    if (!hasSl) {
      breakdown.push({
        direction: pos.direction,
        entry: pos.entry,
        sl: null,
        lot_size: pos.lot_size,
        floating_pnl: pos.floating_pnl,
        floating_pnl_currency: pos.floating_pnl_currency,
        nominal_entry_risk: null,
        locked_profit_at_sl: null,
        remaining_adverse_risk: null,
        has_stop_loss: false,
        stop_beyond_breakeven: false,
        risk_status: "missing_sl",
      });
      allNominalKnown = false;
      allRemainingKnown = false;
      continue;
    }

    if (
      pos.entry == null ||
      !Number.isFinite(pos.entry) ||
      pos.lot_size == null ||
      !Number.isFinite(pos.lot_size) ||
      pos.lot_size <= 0
    ) {
      breakdown.push({
        direction: pos.direction,
        entry: pos.entry,
        sl: pos.sl,
        lot_size: pos.lot_size,
        floating_pnl: pos.floating_pnl,
        floating_pnl_currency: pos.floating_pnl_currency,
        nominal_entry_risk: null,
        locked_profit_at_sl: null,
        remaining_adverse_risk: null,
        has_stop_loss: true,
        stop_beyond_breakeven: false,
        risk_status: "missing_fields",
      });
      allNominalKnown = false;
      allRemainingKnown = false;
      continue;
    }

    const perPoint = pos.lot_size * spec.contractSize;
    const isBuy = pos.direction === "Buy";
    const pnlAtSl = roundToDecimals(
      (isBuy ? pos.sl! - pos.entry : pos.entry - pos.sl!) * perPoint,
      2,
    );
    const stopBeyondBe = pnlAtSl > 0;
    const nominalRisk = pnlAtSl < 0 ? roundToDecimals(-pnlAtSl, 2) : 0;
    const lockedProfit = pnlAtSl > 0 ? roundToDecimals(pnlAtSl, 2) : null;
    sumNominal += nominalRisk;

    let currentPnl: number | null = null;
    if (pos.floating_pnl != null && Number.isFinite(pos.floating_pnl) && posFloatCcy === spec.quote) {
      currentPnl = pos.floating_pnl;
    } else if (pos.current_price != null && Number.isFinite(pos.current_price) && pos.current_price > 0) {
      currentPnl = roundToDecimals(
        (isBuy ? pos.current_price - pos.entry : pos.entry - pos.current_price) * perPoint,
        2,
      );
    }

    let remainingRisk: number | null = null;
    if (currentPnl != null) {
      remainingRisk = roundToDecimals(Math.max(0, currentPnl - pnlAtSl), 2);
      sumRemaining += remainingRisk;
    } else {
      allRemainingKnown = false;
    }

    breakdown.push({
      direction: pos.direction,
      entry: pos.entry,
      sl: pos.sl,
      lot_size: pos.lot_size,
      floating_pnl: pos.floating_pnl,
      floating_pnl_currency: pos.floating_pnl_currency,
      nominal_entry_risk: nominalRisk,
      locked_profit_at_sl: lockedProfit,
      remaining_adverse_risk: remainingRisk,
      has_stop_loss: true,
      stop_beyond_breakeven: stopBeyondBe,
      risk_status: "verified",
    });
  }

  if (missingSlSeen) {
    unavailableReasons.push(
      "At least one existing position has no verified SL — stop-based exposure is reported as unknown rather than zero.",
    );
  }
  if (merged.length > 0 && !allRemainingKnown && !missingSlSeen && spec.contractSize != null) {
    unavailableReasons.push(
      "Current price or floating P/L in the instrument quote currency is unavailable for remaining-risk calculation.",
    );
  }

  const convRate =
    acctCcy && spec.quote && acctCcy === spec.quote
      ? 1
      : typeof args.profitToAccountRate === "number" &&
          Number.isFinite(args.profitToAccountRate) &&
          args.profitToAccountRate > 0
        ? args.profitToAccountRate
        : null;

  let additionalPlannedRisk: number | null = null;
  if (spec.contractSize != null && spec.quote != null) {
    if (
      typeof args.proposedEntry === "number" &&
      Number.isFinite(args.proposedEntry) &&
      typeof args.proposedSl === "number" &&
      Number.isFinite(args.proposedSl) &&
      typeof args.proposedLotSize === "number" &&
      Number.isFinite(args.proposedLotSize) &&
      args.proposedLotSize > 0
    ) {
      const dist =
        args.proposedDirection === "Buy"
          ? Math.max(0, args.proposedEntry - args.proposedSl)
          : args.proposedDirection === "Sell"
            ? Math.max(0, args.proposedSl - args.proposedEntry)
            : Math.abs(args.proposedEntry - args.proposedSl);
      additionalPlannedRisk = roundToDecimals(dist * args.proposedLotSize * spec.contractSize, 2);
    } else if (
      typeof args.proposedPlannedCashRisk === "number" &&
      Number.isFinite(args.proposedPlannedCashRisk) &&
      args.proposedPlannedCashRisk >= 0 &&
      convRate != null &&
      convRate > 0
    ) {
      additionalPlannedRisk = roundToDecimals(args.proposedPlannedCashRisk / convRate, 2);
    }
  }

  const existingNominalRisk = allNominalKnown ? roundToDecimals(sumNominal, 2) : null;
  const existingFloatingPnl = allFloatingKnown ? roundToDecimals(sumFloating, 2) : null;
  const remainingAdverseRisk = allRemainingKnown ? roundToDecimals(sumRemaining, 2) : null;

  const potentialCumulativeLoss =
    existingNominalRisk != null && additionalPlannedRisk != null
      ? roundToDecimals(existingNominalRisk + additionalPlannedRisk, 2)
      : null;
  const potentialSimultaneousRisk = potentialCumulativeLoss;

  const sameCurrencyOrConvertedForPct = Boolean(balance != null && acctCcy && spec.quote && convRate != null);
  if (balance != null && acctCcy && spec.quote && acctCcy !== spec.quote && convRate == null) {
    unavailableReasons.push(
      `Account currency (${acctCcy}) differs from instrument quote risk currency (${spec.quote}) without a live conversion rate — balance percentage calculations are omitted.`,
    );
  }

  const existingFloatingAcct =
    existingFloatingPnl != null && convRate != null
      ? roundToDecimals(existingFloatingPnl * convRate, 2)
      : null;
  const accountEquity =
    sameCurrencyOrConvertedForPct && balance != null && existingFloatingAcct != null
      ? roundToDecimals(balance + existingFloatingAcct, 2)
      : null;

  const toAcctPct = (amtQuote: number | null, denomAcct: number | null) =>
    amtQuote != null && denomAcct != null && denomAcct > 0 && convRate != null
      ? roundToDecimals(((amtQuote * convRate) / denomAcct) * 100, 2)
      : null;

  const existingNominalPct = sameCurrencyOrConvertedForPct ? toAcctPct(existingNominalRisk, balance) : null;
  const additionalPlannedPct = sameCurrencyOrConvertedForPct ? toAcctPct(additionalPlannedRisk, balance) : null;
  const potentialCumulativePct = sameCurrencyOrConvertedForPct ? toAcctPct(potentialCumulativeLoss, balance) : null;
  const remainingForwardOnEquityPct =
    sameCurrencyOrConvertedForPct &&
    accountEquity != null &&
    accountEquity > 0 &&
    remainingAdverseRisk != null &&
    additionalPlannedRisk != null
      ? toAcctPct(roundToDecimals(remainingAdverseRisk + additionalPlannedRisk, 2), accountEquity)
      : null;

  const hedgingMode: "hedging" | "netting" = args.accountHedgingMode === "netting" ? "netting" : "hedging";
  let hedgingNettingNote: string | null = null;
  if (timing.timingClassification === "opposing_direction") {
    hedgingNettingNote =
      hedgingMode === "netting"
        ? "Netting account mode: executing an opposite order reduces or closes your existing open position rather than running two separate positions."
        : "Hedging account mode: holding opposite Buy + Sell trades incurs double spread/swap costs and may violate Prop Firm hedging rules.";
  } else if (hedgingMode === "netting" && timing.timingClassification === "simultaneous_same_direction") {
    hedgingNettingNote =
      "Netting account mode: an additional same-direction fill merges into one netted average entry price and single SL/TP unless managed carefully.";
  }

  const normP = normalizePair(args.pair) || args.pair.toUpperCase();
  const correlatedExposureNote = (() => {
    if (normP.startsWith("XAU") || normP.startsWith("XAG")) {
      return "Metals correlation check: XAUUSD/XAGUSD and USD pairs often move together during USD macro shocks — avoid counting unscreened positions on other charts as zero exposure.";
    }
    if (isCryptoSymbol(normP)) {
      return "Crypto correlation check: BTCUSD/ETHUSD/altcoin CFDs carry high cross-asset beta and wider spreads — check off-chart crypto exposure before stacking.";
    }
    return "Correlation & multi-chart check: positions on other correlated pairs (e.g., EURUSD/GBPUSD or USD crosses) compound directional risk and are unknown from a single chart.";
  })();

  const propDailyRem =
    typeof args.dailyDdRemainingPct === "number" && Number.isFinite(args.dailyDdRemainingPct)
      ? roundToDecimals(Math.max(0, args.dailyDdRemainingPct), 2)
      : typeof args.maxDailyDrawdownPct === "number" && Number.isFinite(args.maxDailyDrawdownPct)
        ? roundToDecimals(Math.max(0, args.maxDailyDrawdownPct), 2)
        : null;
  const propOverallRem =
    typeof args.overallDdRemainingPct === "number" && Number.isFinite(args.overallDdRemainingPct)
      ? roundToDecimals(Math.max(0, args.overallDdRemainingPct), 2)
      : typeof args.maxOverallDrawdownPct === "number" && Number.isFinite(args.maxOverallDrawdownPct)
        ? roundToDecimals(Math.max(0, args.maxOverallDrawdownPct), 2)
        : null;
  const propTightest = [propDailyRem, propOverallRem].filter((v): v is number => v != null);
  const combinedRiskExceedsPropDd = Boolean(
    propTightest.length > 0 &&
      potentialCumulativePct != null &&
      potentialCumulativePct > Math.min(...propTightest) + 1e-8,
  );
  if (combinedRiskExceedsPropDd && propTightest.length > 0) {
    unavailableReasons.push(
      `Combined simultaneous stop-out risk (~${potentialCumulativePct}% of balance) exceeds remaining Prop Firm drawdown allowance (~${Math.min(...propTightest).toFixed(2)}%).`,
    );
  }

  let marginNote: string | null = null;
  if (balance != null && convRate != null && spec.contractSize != null && spec.quote === "USD") {
    const lev =
      typeof args.accountLeverage === "number" && Number.isFinite(args.accountLeverage) && args.accountLeverage >= 1
        ? args.accountLeverage
        : 100;
    const totalLots =
      merged.reduce((acc, p) => acc + (p.lot_size ?? 0), 0) +
      (typeof args.proposedLotSize === "number" && args.proposedLotSize > 0 ? args.proposedLotSize : 0);
    const refPx =
      (typeof args.proposedEntry === "number" && args.proposedEntry > 0 ? args.proposedEntry : null) ??
      merged.find((p) => p.current_price != null)?.current_price ??
      merged.find((p) => p.entry != null)?.entry ??
      null;
    if (totalLots > 0 && refPx != null) {
      const estCombinedMargin = roundToDecimals((totalLots * spec.contractSize * refPx * convRate) / lev, 2);
      if (estCombinedMargin > balance) {
        marginNote = `Estimated combined margin (${estCombinedMargin.toFixed(2)} ${acctCcy} at 1:${lev}${args.accountLeverage ? "" : " illustrative"}) exceeds account balance (${balance.toFixed(2)} ${acctCcy}) — insufficient margin risk.`;
        unavailableReasons.push(marginNote);
      }
    }
  }

  return {
    pair: normalizePair(args.pair) || args.pair,
    contract_size: spec.contractSize,
    contract_spec_source: spec.specSource,
    contract_assumption_note: contractNote,
    risk_currency: spec.quote,
    account_currency: acctCcy,
    account_balance: balance,
    account_equity: accountEquity,
    configured_risk_per_trade_pct: cfgRiskPct,
    positions: breakdown,
    existing_nominal_risk: existingNominalRisk,
    existing_floating_pnl: existingFloatingPnl,
    remaining_adverse_risk: remainingAdverseRisk,
    additional_planned_risk: additionalPlannedRisk,
    potential_simultaneous_risk: potentialSimultaneousRisk,
    potential_cumulative_loss: potentialCumulativeLoss,
    existing_nominal_risk_pct: existingNominalPct,
    additional_planned_risk_pct: additionalPlannedPct,
    potential_cumulative_risk_pct: potentialCumulativePct,
    remaining_forward_risk_on_equity_pct: remainingForwardOnEquityPct,
    timing_classification: timing.timingClassification,
    pending_order_overlap: timing.pendingOverlap,
    sequential_condition_note: timing.note,
    account_hedging_mode: hedgingMode,
    hedging_netting_note: hedgingNettingNote,
    correlated_exposure_note: correlatedExposureNote,
    prop_daily_dd_remaining_pct: propDailyRem,
    prop_overall_dd_remaining_pct: propOverallRem,
    combined_risk_exceeds_prop_dd: combinedRiskExceedsPropDd,
    margin_note: marginNote,
    profit_to_account_rate_used: convRate,
    stop_risk_complete: allNominalKnown,
    calculations_unavailable_reasons: Array.from(new Set(unavailableReasons)),
    risk_scope_distinction_note:
      cfgRiskPct != null
        ? `Configured risk per trade (${cfgRiskPct}%) sizes each individual setup and is distinct from total combined exposure or daily drawdown limits.`
        : "Configured risk-per-trade settings size individual trades and remain distinct from daily drawdown and total account exposure limits.",
  };
}

export function buildAdditionalEntryExposureContext(args: {
  pair: string;
  market?: string | null;
  userPositions?: readonly OpenPosition[] | null;
  chartPositions?: readonly DetectedPositionItem[] | null;
  intendedDirection?: "Buy" | "Sell" | null;
  proposedOrderType?: string | null;
  proposedEntry?: number | null;
  proposedSl?: number | null;
  proposedLotSize?: number | null;
  proposedPlannedCashRisk?: number | null;
  accountBalance?: number | null;
  accountCurrency?: string | null;
  configuredRiskPerTradePct?: number | null;
  accountHedgingMode?: "hedging" | "netting";
  maxDailyDrawdownPct?: number | null;
  maxOverallDrawdownPct?: number | null;
  dailyDdRemainingPct?: number | null;
  overallDdRemainingPct?: number | null;
  accountLeverage?: number | null;
  profitToAccountRate?: number | null;
}): AdditionalEntryExposureContext {
  const { merged: verifiedList, hasUser, hasChart } = mergeExistingPositions(
    args.userPositions,
    args.chartPositions,
  );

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

  const combinedExposure =
    verifiedList.length > 0 && hasVerifiedSufficientContext
      ? computeCombinedExposureMetrics({
          pair: args.pair,
          market: args.market,
          userPositions: args.userPositions,
          chartPositions: args.chartPositions,
          hasVerifiedPositionContext: hasVerifiedSufficientContext,
          proposedDirection: intended,
          proposedOrderType: args.proposedOrderType,
          proposedEntry: args.proposedEntry,
          proposedSl: args.proposedSl,
          proposedLotSize: args.proposedLotSize,
          proposedPlannedCashRisk: args.proposedPlannedCashRisk,
          accountBalance: args.accountBalance,
          accountCurrency: args.accountCurrency,
          configuredRiskPerTradePct: args.configuredRiskPerTradePct,
          accountHedgingMode: args.accountHedgingMode,
          maxDailyDrawdownPct: args.maxDailyDrawdownPct,
          maxOverallDrawdownPct: args.maxOverallDrawdownPct,
          dailyDdRemainingPct: args.dailyDdRemainingPct,
          overallDdRemainingPct: args.overallDdRemainingPct,
          accountLeverage: args.accountLeverage,
          profitToAccountRate: args.profitToAccountRate,
        })
      : null;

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
      if (combinedExposure?.timing_classification === "sequential_after_stop") {
        parts.push(
          "Same direction — setup sits beyond the existing stop loss and may execute sequentially under orderly price movement (not guaranteed if price gaps).",
        );
      } else {
        parts.push("Aligns in direction — adding another position increases same-side stacking risk.");
      }
    }
    if (oppositeDirection) {
      parts.push(
        "Conflicts in direction with an existing position — opposing trades do not eliminate risk (hedging / prop-firm rules and whipsaw may apply).",
      );
    }
    if (hasUnprotected) {
      parts.push("At least one existing position has no verified SL (stop-based risk is unknown).");
    }
    if (combinedExposure && combinedExposure.potential_cumulative_loss != null && combinedExposure.risk_currency) {
      const pctText =
        combinedExposure.potential_cumulative_risk_pct != null
          ? ` (~${combinedExposure.potential_cumulative_risk_pct}% of balance)`
          : "";
      parts.push(
        `Combined nominal + planned risk: ${combinedExposure.potential_cumulative_loss.toFixed(2)} ${combinedExposure.risk_currency}${pctText}.`,
      );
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
    combined_exposure: combinedExposure,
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

export type PreviousScanMemoryRow = {
  pair?: string | null;
  timeframe?: string | null;
  trade_type?: string | null;
  scan_mode?: string | null;
  trade_bias?: string | null;
  pending_order_type?: string | null;
  score?: number | null;
  gates?: Record<string, any> | null;
  gates_passed?: number | null;
  invalidation_triggered?: boolean | null;
  invalidation_reason?: string | null;
  open_position?: Record<string, any> | null;
  flags?: unknown;
  scan_audit?: Record<string, any> | null;
  scanned_at?: string | null;
  created_at?: string | null;
};

export type PreviousMarketAssessmentMemory = {
  available: boolean;
  metadata_status: "complete" | "partial_historical" | "stale" | "none";
  pair: string | null;
  timeframe: string | null;
  trade_type: string | null;
  scan_mode: string | null;
  scanned_at: string | null;
  age_minutes: number | null;
  /** Independent market direction (Buy/Sell/WAIT) — never overwritten with an execution-withheld WAIT. */
  previous_market_bias: string | null;
  previous_market_score: number | null;
  previous_gates_passed: number | null;
  previous_gates_total: number | null;
  previous_execution_status: string | null;
  previous_position_restriction: boolean;
  previous_restriction_reason: string | null;
  is_genuine_neutral_wait: boolean;
  is_safety_downgraded_wait: boolean;
  uncertainty_note: string | null;
  memory_summary: string;
};

function memoryMaxAgeMinutes(timeframe?: string | null): number {
  const tfMin = timeframeMinutes(timeframe);
  if (tfMin == null) return 720;
  if (tfMin <= 5) return 180;
  if (tfMin <= 30) return 360;
  if (tfMin <= 60) return 720;
  if (tfMin <= 240) return 1440;
  return 4320;
}

/**
 * Constructs consistency-memory context scoped by instrument, timeframe, trade type,
 * scan mode, and recency, keeping market assessment independent from prior execution holds.
 */
export function buildPreviousMarketAssessmentContext(args: {
  rows: readonly PreviousScanMemoryRow[] | null | undefined;
  pair: string;
  timeframe: string;
  tradeType: string;
  scanMode: "entry" | "management";
  now?: Date;
  maxAgeMinutes?: number;
}): PreviousMarketAssessmentMemory {
  const normPair = normalizePair(args.pair) || args.pair.trim().toUpperCase();
  const normTf = args.timeframe.trim().toUpperCase();
  const normTradeType = args.tradeType.trim().toLowerCase();
  const nowMs = (args.now ?? new Date()).getTime();
  const maxAgeMin = args.maxAgeMinutes ?? memoryMaxAgeMinutes(args.timeframe);

  const matching = (args.rows ?? []).filter((r) => {
    if (!r) return false;
    if (r.pair && (normalizePair(r.pair) || r.pair.trim().toUpperCase()) !== normPair) return false;
    if (r.timeframe && r.timeframe.trim().toUpperCase() !== normTf) return false;
    if (r.trade_type && r.trade_type.trim().toLowerCase() !== normTradeType) return false;
    const rowMode =
      r.scan_mode === "trade_management"
        ? "management"
        : (r.scan_mode ?? "entry").trim().toLowerCase();
    if (rowMode !== args.scanMode) return false;
    return true;
  });

  matching.sort((a, b) => {
    const tA = new Date(a.scanned_at ?? a.created_at ?? 0).getTime() || 0;
    const tB = new Date(b.scanned_at ?? b.created_at ?? 0).getTime() || 0;
    return tB - tA;
  });

  const row = matching[0];
  if (!row) {
    return {
      available: false,
      metadata_status: "none",
      pair: normPair,
      timeframe: normTf,
      trade_type: args.tradeType,
      scan_mode: args.scanMode,
      scanned_at: null,
      age_minutes: null,
      previous_market_bias: null,
      previous_market_score: null,
      previous_gates_passed: null,
      previous_gates_total: null,
      previous_execution_status: null,
      previous_position_restriction: false,
      previous_restriction_reason: null,
      is_genuine_neutral_wait: false,
      is_safety_downgraded_wait: false,
      uncertainty_note: null,
      memory_summary: `No recent prior ${normPair} ${normTf} (${args.tradeType}) scan found — assess independently from the current chart.`,
    };
  }

  const tsRaw = row.scanned_at ?? row.created_at ?? null;
  const tsMs = tsRaw ? new Date(tsRaw).getTime() : NaN;
  const ageMin =
    Number.isFinite(tsMs) && Number.isFinite(nowMs)
      ? Math.max(0, Math.round((nowMs - tsMs) / 60_000))
      : null;

  if (ageMin != null && ageMin > maxAgeMin) {
    return {
      available: false,
      metadata_status: "stale",
      pair: normPair,
      timeframe: normTf,
      trade_type: args.tradeType,
      scan_mode: args.scanMode,
      scanned_at: tsRaw,
      age_minutes: ageMin,
      previous_market_bias: null,
      previous_market_score: null,
      previous_gates_passed: null,
      previous_gates_total: null,
      previous_execution_status: null,
      previous_position_restriction: false,
      previous_restriction_reason: null,
      is_genuine_neutral_wait: false,
      is_safety_downgraded_wait: false,
      uncertainty_note: `Previous ${normPair} ${normTf} scan is ${ageMin} minutes old (exceeds ${maxAgeMin}-minute memory window) and excluded to avoid anchoring on stale price structure.`,
      memory_summary: `Previous ${normPair} ${normTf} scan is stale (${ageMin}m old) — assess the current chart independently.`,
    };
  }

  const audit =
    row.scan_audit && typeof row.scan_audit === "object"
      ? (row.scan_audit as Record<string, any>)
      : null;
  const opp =
    audit?.market_opportunity && typeof audit.market_opportunity === "object"
      ? (audit.market_opportunity as Record<string, any>)
      : null;
  const execStatus = cleanOppString(audit?.execution_status);
  const flagBlob = extractFlagStrings(row.flags).join(" | ");

  const hasPosFlags =
    CONFIRMED_POSITION_FLAG_RE.test(flagBlob) ||
    UNCERTAIN_POSITION_FLAG_RE.test(flagBlob) ||
    /\b(?:additional_entry_unverified_exposure|existing_position_levels_reused)\b/i.test(flagBlob);
  const hasOpenPosObj =
    Boolean(row.open_position && typeof row.open_position === "object") &&
    ["confirmed", "suspected"].includes(String((row.open_position as any).status ?? ""));
  const positionRestricted = Boolean(
    execStatus === "existing_position_hold" ||
      execStatus === "clarification_required" ||
      execStatus === "additional_entry_unverified_exposure" ||
      execStatus === "reused_position_levels_blocked" ||
      audit?.open_position_detected === true ||
      audit?.execution_authorized === false ||
      hasPosFlags ||
      hasOpenPosObj,
  );
  const safetyDowngraded = Boolean(
    audit?.safety_downgraded === true ||
      (typeof row.invalidation_reason === "string" &&
        row.invalidation_reason.startsWith("Safety check:")),
  );

  const oppBias = cleanOppString(opp?.bias);
  const oppScore = positiveNumOrNull(opp?.score) ?? positiveNumOrNull(row.score);
  const oppGatesPassed =
    signedNumOrNull(opp?.gates_passed) ?? signedNumOrNull(row.gates_passed);
  const gateCountFromObj =
    row.gates && typeof row.gates === "object" && !Array.isArray(row.gates)
      ? Object.values(row.gates).filter((g) => g && typeof g === "object").length || null
      : null;
  const oppGatesTotal = signedNumOrNull(opp?.gates_total) ?? gateCountFromObj;

  if (positionRestricted) {
    const restrictionReason =
      execStatus === "clarification_required"
        ? "Possible open position required clarification"
        : execStatus === "additional_entry_unverified_exposure"
          ? "Additional-entry exposure was unverified"
          : execStatus === "reused_position_levels_blocked"
            ? "Prospective levels replicated an existing open position"
            : "Existing open position detected on chart";

    if (oppBias) {
      return {
        available: true,
        metadata_status: "complete",
        pair: normPair,
        timeframe: normTf,
        trade_type: args.tradeType,
        scan_mode: args.scanMode,
        scanned_at: tsRaw,
        age_minutes: ageMin,
        previous_market_bias: oppBias,
        previous_market_score: oppScore,
        previous_gates_passed: oppGatesPassed,
        previous_gates_total: oppGatesTotal,
        previous_execution_status: execStatus ?? "existing_position_hold",
        previous_position_restriction: true,
        previous_restriction_reason: restrictionReason,
        is_genuine_neutral_wait: false,
        is_safety_downgraded_wait: false,
        uncertainty_note: null,
        memory_summary: `Prior ${normPair} ${normTf} (${args.tradeType}) scan assessed ${oppBias} market bias (${oppScore ?? "—"}, ${oppGatesPassed ?? "—"}/${oppGatesTotal ?? 5} gates) while execution was withheld (${restrictionReason}) — NOT a neutral WAIT verdict.`,
      };
    }

    return {
      available: true,
      metadata_status: "partial_historical",
      pair: normPair,
      timeframe: normTf,
      trade_type: args.tradeType,
      scan_mode: args.scanMode,
      scanned_at: tsRaw,
      age_minutes: ageMin,
      previous_market_bias: null,
      previous_market_score: oppScore,
      previous_gates_passed: oppGatesPassed,
      previous_gates_total: oppGatesTotal,
      previous_execution_status: execStatus ?? "existing_position_hold",
      previous_position_restriction: true,
      previous_restriction_reason: restrictionReason,
      is_genuine_neutral_wait: false,
      is_safety_downgraded_wait: false,
      uncertainty_note:
        "Prior WAIT resulted from an open-position restriction and lacks independent market_opportunity bias metadata; do not infer either neutral WAIT or directional bias from it.",
      memory_summary: `Prior ${normPair} ${normTf} scan was held due to ${restrictionReason} and lacks stored market bias metadata — treat prior direction as unknown and evaluate freshly.`,
    };
  }

  if (safetyDowngraded) {
    const preRepairRaw = cleanOppString(audit?.raw_trade_bias);
    const nonWaitRaw =
      preRepairRaw && !/^(WAIT|CONDITIONAL)$/i.test(preRepairRaw) ? preRepairRaw : null;
    const resolvedBias = oppBias ?? nonWaitRaw;
    return {
      available: true,
      metadata_status: resolvedBias ? "complete" : "partial_historical",
      pair: normPair,
      timeframe: normTf,
      trade_type: args.tradeType,
      scan_mode: args.scanMode,
      scanned_at: tsRaw,
      age_minutes: ageMin,
      previous_market_bias: resolvedBias,
      previous_market_score: oppScore,
      previous_gates_passed: oppGatesPassed,
      previous_gates_total: oppGatesTotal,
      previous_execution_status: execStatus ?? "safety_downgraded",
      previous_position_restriction: false,
      previous_restriction_reason: "Automated stop/R:R safety check withheld execution",
      is_genuine_neutral_wait: false,
      is_safety_downgraded_wait: true,
      uncertainty_note: resolvedBias
        ? null
        : "Prior scan was downgraded by deterministic stop/R:R safety checks; treat prior direction as unverified.",
      memory_summary: resolvedBias
        ? `Prior ${normPair} ${normTf} scan leaned ${resolvedBias} before deterministic stop/R:R safety checks withheld execution — assess current chart independently.`
        : `Prior ${normPair} ${normTf} scan was downgraded by deterministic safety checks — assess current chart independently.`,
    };
  }

  const rawTradeBias = cleanOppString(row.trade_bias);
  const rawPendingType = cleanOppString(row.pending_order_type);
  const isWaitVerdict = rawTradeBias != null && /^(WAIT|NEUTRAL|NO[_\s-]?TRADE)$/i.test(rawTradeBias);

  if (isWaitVerdict && !oppBias) {
    // Preserve uncertainty if audit metadata is absent on an ambiguous historical WAIT row.
    const hasAmbiguousHistoricalState =
      audit == null && (Boolean(row.open_position) || Boolean(row.invalidation_triggered));
    if (hasAmbiguousHistoricalState) {
      return {
        available: true,
        metadata_status: "partial_historical",
        pair: normPair,
        timeframe: normTf,
        trade_type: args.tradeType,
        scan_mode: args.scanMode,
        scanned_at: tsRaw,
        age_minutes: ageMin,
        previous_market_bias: null,
        previous_market_score: oppScore,
        previous_gates_passed: oppGatesPassed,
        previous_gates_total: oppGatesTotal,
        previous_execution_status: null,
        previous_position_restriction: false,
        previous_restriction_reason: row.invalidation_reason ?? null,
        is_genuine_neutral_wait: false,
        is_safety_downgraded_wait: false,
        uncertainty_note:
          "Historical WAIT row lacks scan_audit metadata alongside invalidation/open_position context — prior market direction preserved as unknown.",
        memory_summary: `Prior ${normPair} ${normTf} historical WAIT lacks complete metadata — evaluate current chart independently.`,
      };
    }

    return {
      available: true,
      metadata_status: audit ? "complete" : "partial_historical",
      pair: normPair,
      timeframe: normTf,
      trade_type: args.tradeType,
      scan_mode: args.scanMode,
      scanned_at: tsRaw,
      age_minutes: ageMin,
      previous_market_bias: "WAIT",
      previous_market_score: oppScore,
      previous_gates_passed: oppGatesPassed,
      previous_gates_total: oppGatesTotal,
      previous_execution_status: execStatus ?? "standard_entry",
      previous_position_restriction: false,
      previous_restriction_reason: null,
      is_genuine_neutral_wait: true,
      is_safety_downgraded_wait: false,
      uncertainty_note: null,
      memory_summary: `Prior ${normPair} ${normTf} (${args.tradeType}) scan was a genuine neutral/unconfirmed WAIT (${oppScore ?? "—"}, ${oppGatesPassed ?? "—"}/${oppGatesTotal ?? 5} gates). Re-evaluate freshly for any new evidence.`,
    };
  }

  const standaloneBias = oppBias ?? (/^PENDING/i.test(rawTradeBias ?? "") && rawPendingType ? rawPendingType : rawTradeBias);
  return {
    available: standaloneBias != null,
    metadata_status: audit && standaloneBias ? "complete" : standaloneBias ? "partial_historical" : "none",
    pair: normPair,
    timeframe: normTf,
    trade_type: args.tradeType,
    scan_mode: args.scanMode,
    scanned_at: tsRaw,
    age_minutes: ageMin,
    previous_market_bias: standaloneBias,
    previous_market_score: oppScore,
    previous_gates_passed: oppGatesPassed,
    previous_gates_total: oppGatesTotal,
    previous_execution_status: execStatus ?? "standard_entry",
    previous_position_restriction: false,
    previous_restriction_reason: null,
    is_genuine_neutral_wait: false,
    is_safety_downgraded_wait: false,
    uncertainty_note: standaloneBias ? null : "Historical scan lacks directional metadata.",
    memory_summary: standaloneBias
      ? `Prior ${normPair} ${normTf} (${args.tradeType}) scan returned ${standaloneBias} (${oppScore ?? "—"}, ${oppGatesPassed ?? "—"}/${oppGatesTotal ?? 5} gates). Re-evaluate current chart structure independently.`
      : `Prior ${normPair} ${normTf} scan lacked directional metadata — assess current chart independently.`,
  };
}

/**
 * Detects whether AI-returned prospective order levels merely replicate an existing
 * open position's own entry and stop-loss (or entry+TP) instead of assessing a new setup.
 * Sharing a structural target TP with a distinct entry and SL remains permitted.
 */
export function detectReusedExistingPositionLevels(args: {
  parsed: Record<string, any>;
  pair: string;
  market?: string | null;
  userPositions?: readonly OpenPosition[] | null;
  chartPositions?: readonly DetectedPositionItem[] | null;
}): { reused: boolean; matchedDescription: string | null } {
  const { parsed } = args;
  const spec = resolveVerifiedInstrumentSpec(args.pair, args.market);
  const { merged } = mergeExistingPositions(
    args.userPositions,
    args.chartPositions,
    spec.spreadTolerancePrice || 5,
  );
  if (!merged.length) return { reused: false, matchedDescription: null };

  const candidates: {
    direction: "Buy" | "Sell" | null;
    entry: number | null;
    sl: number | null;
    tp: number | null;
  }[] = [];
  const pEntry = positiveNumOrNull(parsed.pending_entry);
  const pSl = positiveNumOrNull(parsed.pending_stop_loss);
  const pTp = positiveNumOrNull(parsed.pending_take_profit);
  if (pEntry != null || pSl != null) {
    candidates.push({
      direction: normDirection(parsed.pending_order_type ?? parsed.trade_bias),
      entry: pEntry,
      sl: pSl,
      tp: pTp,
    });
  }
  const lEntry = positiveNumOrNull(parsed.entry);
  const lSl = positiveNumOrNull(parsed.stop_loss);
  const lTp = positiveNumOrNull(parsed.take_profit) ?? positiveNumOrNull(parsed.tp2);
  if (lEntry != null || lSl != null) {
    candidates.push({
      direction: normDirection(parsed.trade_bias),
      entry: lEntry,
      sl: lSl,
      tp: lTp,
    });
  }

  for (const cand of candidates) {
    if (cand.entry == null) continue;
    const tol = Math.max(spec.spreadTolerancePrice * 0.5, cand.entry * 0.00025);
    for (const ex of merged) {
      const sameDir = !cand.direction || !ex.direction || cand.direction === ex.direction;
      const slMatches = ex.sl != null && cand.sl != null && Math.abs(cand.sl - ex.sl) <= tol;
      const tpMatches = ex.tp != null && cand.tp != null && Math.abs(cand.tp - ex.tp) <= tol;
      if (ex.entry != null && Math.abs(cand.entry - ex.entry) <= tol && slMatches) {
        return {
          reused: true,
          matchedDescription: `${ex.direction} @ ${ex.entry} (SL ${ex.sl})`,
        };
      }
      if (sameDir && slMatches && tpMatches) {
        return {
          reused: true,
          matchedDescription: `${ex.direction} (SL ${ex.sl}, TP ${ex.tp})`,
        };
      }
    }
  }

  return { reused: false, matchedDescription: null };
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
    accountHedgingMode?: "hedging" | "netting";
    accountBalance?: number | null;
    accountCurrency?: string | null;
    configuredRiskPerTradePct?: number | null;
    maxDailyDrawdownPct?: number | null;
    maxOverallDrawdownPct?: number | null;
    dailyDdRemainingPct?: number | null;
    overallDdRemainingPct?: number | null;
    accountLeverage?: number | null;
    profitToAccountRate?: number | null;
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

  const hasValidLiveOrder =
    normDirection(out.trade_bias) != null &&
    positiveNumOrNull(out.entry) != null &&
    positiveNumOrNull(out.stop_loss) != null &&
    (positiveNumOrNull(out.take_profit) ?? positiveNumOrNull(out.tp2)) != null &&
    out.invalidation_triggered !== true &&
    out.hard_block_triggered !== true &&
    !/^(WAIT|CONDITIONAL)$/i.test(String(out.trade_bias ?? "").trim());
  const hasValidPendingOrder =
    typeof out.pending_order_type === "string" &&
    out.pending_order_type.trim().length > 0 &&
    positiveNumOrNull(out.pending_entry) != null &&
    positiveNumOrNull(out.pending_stop_loss) != null &&
    positiveNumOrNull(out.pending_take_profit) != null &&
    out.invalidation_triggered !== true &&
    out.hard_block_triggered !== true &&
    !/^(WAIT|CONDITIONAL)$/i.test(String(out.trade_bias ?? "").trim());
  const hasDistinctExecutableSetup = hasValidLiveOrder || hasValidPendingOrder;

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

  // Case 1a: Ambiguous / suspected position markers ALWAYS require human clarification
  if (detectionStatus === "suspected") {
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
      out.detected_position = primary;
      out.detected_positions = positions;
      out.no_entry_reason = primary.advisory_message ?? buildUnavailableAdvisoryMessage();
      out.flags = addFlag(
        removeFlagsMatching(out.flags, CONFIRMED_POSITION_FLAG_RE),
        "open_position_uncertain",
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

  // Case 1b: Detection service unavailable (`unknown`, no suspected markers seen):
  // disclose unverified broker exposure clearly rather than blocking valid setups as WAIT.
  if (detectionStatus === "unknown") {
    const hasExplicitUserClarification =
      ctx.requestContext === "additional_entry" && (ctx.userPositions?.length ?? 0) > 0;
    if (!hasExplicitUserClarification) {
      out.open_position_detected = false;
      out.detected_position = null;
      out.detected_positions = [];
      out.execution_authorized = hasDistinctExecutableSetup;
      out.execution_status = hasDistinctExecutableSetup
        ? "standard_entry_unverified_broker"
        : "clarification_required";
      out.flags = addFlag(
        removeFlagsMatching(out.flags, CONFIRMED_POSITION_FLAG_RE),
        "position_detection_unavailable",
      );
      out.total_open_positions_context = sanitizeUnknownBrokerPositionsContext(
        out.total_open_positions_context,
        {
          openPositionsProvided: Boolean(ctx.userPositions?.length),
          detectedPosition: primary,
          detectionStatus: "unknown",
        },
      );
      if (!hasDistinctExecutableSetup && !out.no_entry_reason) {
        out.no_entry_reason = buildUnavailableAdvisoryMessage();
      }
      return {
        result: out as T,
        detectedPosition: primary,
        detectedPositions: positions,
        detectionStatus: "unknown",
        enforcedOpenPositionWait: !hasDistinctExecutableSetup,
        additionalEntryContext: null,
      };
    }
  }

  // Case 2: Confirmed open position(s) visible on chart during New Setup (`new_entry`):
  // - Never allow reusing existing position Entry+SL levels (`reused_position_levels_blocked`)
  // - Never force a trade when no valid setup exists (`existing_position_hold`)
  // - When a distinct valid setup exists and exposure is verified, evaluate it alongside
  //   existing/stacking exposure (`existing_position_with_new_setup`) without requiring a 2nd scan.
  if (ctx.requestContext !== "additional_entry" && detectionStatus === "confirmed") {
    const reusedLevels = detectReusedExistingPositionLevels({
      parsed: out,
      pair: ctx.pair,
      userPositions: ctx.userPositions,
      chartPositions: positions,
    });
    if (reusedLevels.reused) {
      const blockMsg = `Prospective entry and stop-loss levels replicated the existing open position (${reusedLevels.matchedDescription ?? "existing levels"}) rather than identifying an independent setup. Execution is withheld until a distinct prospective entry is verified.`;
      clearOrderFieldsOnAdvisory(out);
      out.trade_bias = "WAIT";
      out.execution_authorization = "wait";
      if (out.rationale && typeof out.rationale === "object") out.rationale.verdict = "WAIT";
      if (out.confidence && typeof out.confidence === "object") out.confidence.verdict = "WAIT";
      out.execution_authorized = false;
      out.execution_status = "reused_position_levels_blocked";
      out.open_position_detected = true;
      out.detected_position = primary;
      out.detected_positions = positions;
      out.no_entry_reason = blockMsg;
      out.flags = addFlag(
        removeFlagsMatching(out.flags, UNCERTAIN_POSITION_FLAG_RE),
        "existing_position_levels_reused",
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

    if (hasDistinctExecutableSetup) {
        const dir =
        normDirection(marketOpportunity.bias) ??
        normDirection(out.pending_order_type) ??
        normDirection(out.entry_order_type) ??
        normDirection(out.trade_bias);
      const propEntry = hasValidPendingOrder
        ? positiveNumOrNull(out.pending_entry) ?? positiveNumOrNull(out.entry)
        : positiveNumOrNull(out.entry);
      const propSl = hasValidPendingOrder
        ? positiveNumOrNull(out.pending_stop_loss) ?? positiveNumOrNull(out.stop_loss)
        : positiveNumOrNull(out.stop_loss);
      const propLot = hasValidPendingOrder
        ? positiveNumOrNull(out.pending_lot_size) ?? positiveNumOrNull(out.suggested_lot_size) ?? positiveNumOrNull(out.user_lot_size)
        : positiveNumOrNull(out.suggested_lot_size) ?? positiveNumOrNull(out.user_lot_size);
      const newSetupExposureContext = buildAdditionalEntryExposureContext({
        pair: ctx.pair,
        userPositions: ctx.userPositions,
        chartPositions: positions,
        intendedDirection: dir,
        proposedOrderType: out.pending_order_type ?? out.entry_order_type ?? null,
        proposedEntry: propEntry,
        proposedSl: propSl,
        proposedLotSize: propLot,
        accountBalance: ctx.accountBalance,
        accountCurrency: ctx.accountCurrency,
        configuredRiskPerTradePct: ctx.configuredRiskPerTradePct,
        accountHedgingMode: ctx.accountHedgingMode,
        maxDailyDrawdownPct: ctx.maxDailyDrawdownPct,
        maxOverallDrawdownPct: ctx.maxOverallDrawdownPct,
        dailyDdRemainingPct: ctx.dailyDdRemainingPct,
        overallDdRemainingPct: ctx.overallDdRemainingPct,
        accountLeverage: ctx.accountLeverage,
        profitToAccountRate: ctx.profitToAccountRate,
      });

      if (!newSetupExposureContext.has_verified_position_context) {
        clearOrderFieldsOnAdvisory(out);
        out.trade_bias = "WAIT";
        out.execution_authorization = "wait";
        if (out.rationale && typeof out.rationale === "object") out.rationale.verdict = "WAIT";
        if (out.confidence && typeof out.confidence === "object") out.confidence.verdict = "WAIT";
        out.execution_authorized = false;
        out.execution_status = "additional_entry_unverified_exposure";
        out.open_position_detected = true;
        out.detected_position = primary;
        out.detected_positions = positions;
        out.additional_entry_context = newSetupExposureContext;
        out.no_entry_reason = newSetupExposureContext.exposure_summary;
        out.flags = addFlag(
          addFlag(
            removeFlagsMatching(out.flags, UNCERTAIN_POSITION_FLAG_RE),
            "open_position_detected",
          ),
          "additional_entry_unverified_exposure",
        );
        return {
          result: out as T,
          detectedPosition: primary,
          detectedPositions: positions,
          detectionStatus: "confirmed",
          enforcedOpenPositionWait: true,
          additionalEntryContext: newSetupExposureContext,
        };
      }

      out.execution_authorized = true;
      out.execution_status = "existing_position_with_new_setup";
      out.open_position_detected = true;
      out.detected_position = primary;
      out.detected_positions = positions;
      out.additional_entry_context = newSetupExposureContext;
      out.flags = addFlag(
        removeFlagsMatching(out.flags, UNCERTAIN_POSITION_FLAG_RE),
        "open_position_detected",
      );
      out.total_open_positions_context = sanitizeUnknownBrokerPositionsContext(
        out.total_open_positions_context,
        {
          openPositionsProvided: true,
          detectedPosition: primary,
          detectionStatus: "confirmed",
        },
      );
      return {
        result: out as T,
        detectedPosition: primary,
        detectedPositions: positions,
        detectionStatus: "confirmed",
        enforcedOpenPositionWait: false,
        additionalEntryContext: newSetupExposureContext,
      };
    }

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
    const alreadyReusedBlocked =
      out.execution_status === "reused_position_levels_blocked" ||
      /\bexisting_position_levels_reused\b/i.test(extractFlagStrings(out.flags).join(" | "));
      const dir =
        normDirection(marketOpportunity.bias) ??
        normDirection(out.pending_order_type) ??
        normDirection(out.entry_order_type) ??
        normDirection(out.trade_bias);
    const hasPendingOrder =
      typeof out.pending_order_type === "string" && out.pending_order_type.trim().length > 0;
    const propEntry = hasPendingOrder
      ? positiveNumOrNull(out.pending_entry) ?? positiveNumOrNull(out.entry)
      : positiveNumOrNull(out.entry);
    const propSl = hasPendingOrder
      ? positiveNumOrNull(out.pending_stop_loss) ?? positiveNumOrNull(out.stop_loss)
      : positiveNumOrNull(out.stop_loss);
    const propLot = hasPendingOrder
      ? positiveNumOrNull(out.pending_lot_size) ?? positiveNumOrNull(out.suggested_lot_size) ?? positiveNumOrNull(out.user_lot_size)
      : positiveNumOrNull(out.suggested_lot_size) ?? positiveNumOrNull(out.user_lot_size);
    const additionalEntryContext = buildAdditionalEntryExposureContext({
      pair: ctx.pair,
      userPositions: ctx.userPositions,
      chartPositions: positions,
      intendedDirection: dir,
      proposedOrderType: out.pending_order_type ?? out.entry_order_type ?? null,
      proposedEntry: propEntry,
      proposedSl: propSl,
      proposedLotSize: propLot,
      accountBalance: ctx.accountBalance,
      accountCurrency: ctx.accountCurrency,
      configuredRiskPerTradePct: ctx.configuredRiskPerTradePct,
      accountHedgingMode: ctx.accountHedgingMode,
      maxDailyDrawdownPct: ctx.maxDailyDrawdownPct,
      maxOverallDrawdownPct: ctx.maxOverallDrawdownPct,
      dailyDdRemainingPct: ctx.dailyDdRemainingPct,
      overallDdRemainingPct: ctx.overallDdRemainingPct,
      accountLeverage: ctx.accountLeverage,
      profitToAccountRate: ctx.profitToAccountRate,
    });
    out.additional_entry_context = additionalEntryContext;
    out.detected_position = detectionStatus !== "none" ? primary : null;
    out.detected_positions = positions;
    out.open_position_detected = false;

    // Require verified existing exposure before evaluating level reuse or additional sizing
    if (!alreadyReusedBlocked && !additionalEntryContext.has_verified_position_context) {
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

    const reusedLevels = detectReusedExistingPositionLevels({
      parsed: out,
      pair: ctx.pair,
      userPositions: ctx.userPositions,
      chartPositions: positions,
    });
    if (alreadyReusedBlocked || reusedLevels.reused) {
      const blockMsg =
        typeof out.no_entry_reason === "string" && out.no_entry_reason.trim() && alreadyReusedBlocked
          ? out.no_entry_reason
          : `Prospective entry and stop-loss levels replicated the existing open position (${reusedLevels.matchedDescription ?? "existing levels"}) rather than identifying an independent setup. Execution is withheld until a distinct prospective entry is verified.`;
      clearOrderFieldsOnAdvisory(out);
      out.trade_bias = "WAIT";
      out.execution_authorization = "wait";
      if (out.rationale && typeof out.rationale === "object") out.rationale.verdict = "WAIT";
      if (out.confidence && typeof out.confidence === "object") out.confidence.verdict = "WAIT";
      out.execution_authorized = false;
      out.execution_status = "reused_position_levels_blocked";
      out.no_entry_reason = blockMsg;
      out.flags = addFlag(
        removeFlagsMatching(out.flags, CONFIRMED_POSITION_FLAG_RE),
        "existing_position_levels_reused",
      );
      additionalEntryContext.exposure_summary = blockMsg;
      out.additional_entry_context = additionalEntryContext;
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
  const execStatus = String(data.execution_status ?? "").trim();

  if (
    data.execution_authorized === true &&
    (execStatus === "existing_position_with_new_setup" ||
      execStatus === "standard_entry_unverified_broker" ||
      execStatus === "additional_entry_authorized")
  ) {
    return false;
  }

  if (data.execution_authorized === false) return true;

  if (
    execStatus === "existing_position_hold" ||
    execStatus === "clarification_required" ||
    execStatus === "additional_entry_unverified_exposure" ||
    execStatus === "reused_position_levels_blocked"
  ) {
    return true;
  }

  if (data.open_position_detected === true) return true;

  const audit =
    data.scan_audit && typeof data.scan_audit === "object"
      ? (data.scan_audit as Record<string, any>)
      : null;
  if (
    audit?.execution_authorized === false ||
    audit?.chart_detection_status === "suspected"
  ) {
    return true;
  }
  if (
    audit?.chart_detection_status === "unknown" &&
    audit?.execution_status !== "standard_entry_unverified_broker"
  ) {
    return true;
  }
  if (
    audit?.open_position_detected === true &&
    audit?.execution_status !== "existing_position_with_new_setup" &&
    data.request_context !== "additional_entry"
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
  if (
    (data.request_context === "additional_entry" || execStatus === "existing_position_with_new_setup") &&
    addCtx &&
    addCtx.has_verified_position_context === false
  ) {
    return true;
  }

  const dp =
    data.detected_position && typeof data.detected_position === "object" && !Array.isArray(data.detected_position)
      ? (data.detected_position as Record<string, any>)
      : null;
  if (
    dp &&
    (dp.status === "confirmed" || dp.status === "suspected") &&
    data.request_context !== "additional_entry" &&
    execStatus !== "existing_position_with_new_setup"
  ) {
    return true;
  }

  const flagBlob = extractFlagStrings(data.flags).join(" | ");
  if (
    UNCERTAIN_POSITION_FLAG_RE.test(flagBlob) ||
    /\b(?:additional_entry_unverified_exposure|existing_position_levels_reused)\b/i.test(flagBlob)
  ) {
    return true;
  }
  if (
    CONFIRMED_POSITION_FLAG_RE.test(flagBlob) &&
    data.request_context !== "additional_entry" &&
    execStatus !== "existing_position_with_new_setup"
  ) {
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
