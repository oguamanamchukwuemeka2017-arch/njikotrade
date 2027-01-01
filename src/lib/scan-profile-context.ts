import {
  formatAccountMoney,
  normalizeAccountCurrency,
  resolveInstrumentCurrencySpec,
  SUPPORTED_ACCOUNT_CURRENCIES,
} from "@/lib/currency-support";
import { computeLotSize, type LotFxRateMeta, type LotMarginAssessment } from "@/lib/lot-size";
import {
  applyOpenPositionAwarenessContract,
  buildAdditionalEntryExposureContext,
  isOpenPositionAdvisoryResult,
  sanitizeUnknownBrokerPositionsContext,
  type ChartPositionDetectionResult,
  type RequestContext,
} from "@/lib/open-position-detection";
import { isNonActionableScanResult } from "@/lib/result-display";
import {
  normalizePair,
  RISK_PROFILE_MULTIPLIER,
  resolveRiskProfile,
  type OpenPosition,
  type RiskProfile,
} from "@/lib/scan-shared";

export type SupportedAccountType = "personal" | "prop_firm" | "binary";

export type PropFirmRulesContext = {
  firm_name: string | null;
  stage: string | null;
  account_size: number;
  account_currency: string;
  profit_target: {
    value: number;
    unit: "percent" | "amount";
    currency?: string;
  } | null;
  max_daily_drawdown_pct: number | null;
  max_overall_drawdown_pct: number | null;
  time_limit_days: number | null;
  phase_time_limit_days: number | null;
  no_time_limit: boolean;
  min_trading_days: number | null;
  consistency_rule_cap_pct: number | null;
  daily_reset_timezone: string | null;
  daily_reset_time: string | null;
};

export type BuiltProfileContext = {
  account_type: SupportedAccountType;
  instrument_type: string;
  allowed_instruments: string[] | null;
  account_size: number;
  current_balance: number;
  account_currency: string;
  account_hedging_mode?: "hedging" | "netting";
  account_leverage?: number | null;
  risk_per_trade_pct: number;
  requested_cash_risk?: number | null;
  effective_risk_pct: number | null;
  effective_cash_risk: number | null;
  prop_daily_dd_remaining_pct?: number | null;
  prop_overall_dd_remaining_pct?: number | null;
  prop_max_allowed_risk_pct?: number | null;
  prop_drawdown_capped?: boolean;
  risk_adjustment_reasons?: string[];
  lot_sizing_mode: "automatic" | "manual";
  user_timezone: string;
  auto_post_enabled: boolean;
  riskProfile: ReturnType<typeof resolveRiskProfile>;
  prop_firm_stage: string;
  prop_firm_rules: PropFirmRulesContext | null;
  structuredProfileFields: Record<string, unknown>;
};

export function normalizeAccountType(raw?: unknown): SupportedAccountType {
  if (raw === "prop_firm") return "prop_firm";
  if (raw === "binary") return "binary";
  return "personal";
}

export type EffectiveRiskBudgetResult = {
  requestedRiskPct: number | null;
  multiplier: number;
  effectiveRiskPct: number | null;
  propMaxAllowedRiskPct: number | null;
  propDailyRemainingPct: number | null;
  propOverallRemainingPct: number | null;
  propDrawdownCapped: boolean;
  throttleApplied: boolean;
  adjustmentReasons: string[];
};

export const MAX_AUTOMATIC_RISK_PCT = 10;

const round4 = (n: number) => Math.round(n * 10000) / 10000;

/**
 * Computes transparent effective risk % without arbitrary silent prop-firm caps
 * or double-halving (`Safe 0.5x * throttle 0.5x`):
 *  - Starts from requested `risk_per_trade_pct * RISK_PROFILE_MULTIPLIER` (Custom = 1.0x)
 *  - Applies at most one 0.5x protection halving when loss/drawdown throttle is active
 *    and the mode isn't already downgraded to `Safe (0.5x)`
 *  - For Prop Firm accounts, enforces verified remaining daily & overall drawdown limits
 *    (after subtracting today's realized loss %, open positions %, and pending exposure %)
 */
export function resolveEffectiveRiskBudget(args: {
  accountType: SupportedAccountType;
  isBinaryScan?: boolean;
  riskPerTradePct: number;
  riskProfileApplied: RiskProfile;
  riskProfileAutoDowngraded?: boolean;
  riskProfileNote?: string | null;
  throttleActive: boolean;
  throttleReason?: string | null;
  maxDailyDrawdownPct?: number | null;
  maxOverallDrawdownPct?: number | null;
  dailyDrawdownUsedPct?: number | null;
  currentOverallDrawdownPct?: number | null;
  existingExposureRiskPct?: number | null;
  pendingExposureRiskPct?: number | null;
}): EffectiveRiskBudgetResult {
  if (args.accountType === "binary" || args.isBinaryScan) {
    return {
      requestedRiskPct: null,
      multiplier: 1,
      effectiveRiskPct: null,
      propMaxAllowedRiskPct: null,
      propDailyRemainingPct: null,
      propOverallRemainingPct: null,
      propDrawdownCapped: false,
      throttleApplied: false,
      adjustmentReasons: [],
    };
  }
  const rawPct = Number(args.riskPerTradePct);
  if (!Number.isFinite(rawPct) || rawPct <= 0) {
    return {
      requestedRiskPct: null,
      multiplier: 1,
      effectiveRiskPct: null,
      propMaxAllowedRiskPct: null,
      propDailyRemainingPct: null,
      propOverallRemainingPct: null,
      propDrawdownCapped: false,
      throttleApplied: false,
      adjustmentReasons: [],
    };
  }

  const mult = RISK_PROFILE_MULTIPLIER[args.riskProfileApplied] ?? 1;
  let effective = rawPct * mult;
  const adjustmentReasons: string[] = [];

  if (args.riskProfileAutoDowngraded && args.riskProfileNote) {
    adjustmentReasons.push(args.riskProfileNote);
  } else if (mult !== 1) {
    adjustmentReasons.push(`${args.riskProfileApplied} mode multiplier (${mult}x) applied`);
  }

  // Prevent stacked double-halving when Safe (0.5x) or auto-downgrade is already active
  const alreadyHalvedBySafe = args.riskProfileApplied === "Safe" || Boolean(args.riskProfileAutoDowngraded);
  let throttleApplied = false;
  if (args.throttleActive && !alreadyHalvedBySafe) {
    effective *= 0.5;
    throttleApplied = true;
    adjustmentReasons.push(
      args.throttleReason
        ? `Account protection throttle (0.5x): ${args.throttleReason}`
        : "Account protection throttle (0.5x) applied",
    );
  }

  // Enforce the approved 10% automatic sizing ceiling regardless of Aggressive multiplier
  if (effective > MAX_AUTOMATIC_RISK_PCT + 1e-8) {
    const beforeCeiling = round4(effective);
    effective = MAX_AUTOMATIC_RISK_PCT;
    adjustmentReasons.push(
      `Capped from ${Number(beforeCeiling.toFixed(2))}% to ${MAX_AUTOMATIC_RISK_PCT}% maximum automatic sizing ceiling (${args.riskProfileApplied} ${mult}x cannot exceed 10%).`,
    );
  }

  let propDailyRemainingPct: number | null = null;
  let propOverallRemainingPct: number | null = null;
  let propMaxAllowedRiskPct: number | null = null;
  let propDrawdownCapped = false;

  if (args.accountType === "prop_firm") {
    const existingExp = Math.max(0, Number(args.existingExposureRiskPct ?? 0) || 0);
    const pendingExp = Math.max(0, Number(args.pendingExposureRiskPct ?? 0) || 0);
    const activeExp = existingExp + pendingExp;

    if (
      typeof args.maxDailyDrawdownPct === "number" &&
      Number.isFinite(args.maxDailyDrawdownPct) &&
      args.maxDailyDrawdownPct > 0
    ) {
      const usedDaily = Math.max(0, Number(args.dailyDrawdownUsedPct ?? 0) || 0);
      propDailyRemainingPct = round4(Math.max(0, args.maxDailyDrawdownPct - usedDaily - activeExp));
    }
    if (
      typeof args.maxOverallDrawdownPct === "number" &&
      Number.isFinite(args.maxOverallDrawdownPct) &&
      args.maxOverallDrawdownPct > 0
    ) {
      const usedOverall = Math.max(0, Number(args.currentOverallDrawdownPct ?? 0) || 0);
      propOverallRemainingPct = round4(
        Math.max(0, args.maxOverallDrawdownPct - usedOverall - activeExp),
      );
    }

    const bounds = [propDailyRemainingPct, propOverallRemainingPct].filter(
      (v): v is number => v != null && Number.isFinite(v),
    );
    if (bounds.length > 0) {
      propMaxAllowedRiskPct = round4(Math.min(...bounds));
      if (effective > propMaxAllowedRiskPct + 1e-8) {
        const beforeStr = Number(round4(effective).toFixed(2));
        effective = Math.max(0, propMaxAllowedRiskPct);
        propDrawdownCapped = true;
        adjustmentReasons.push(
          `Reduced from ${beforeStr}% to ${Number(effective.toFixed(2))}% to stay within remaining Prop Firm drawdown allowance (${Number(propMaxAllowedRiskPct.toFixed(2))}% remaining${activeExp > 0 ? `, incl. ${activeExp.toFixed(2)}% existing/pending exposure` : ""}).`,
        );
      }
    }
  }

  return {
    requestedRiskPct: round4(rawPct),
    multiplier: mult,
    effectiveRiskPct: round4(effective),
    propMaxAllowedRiskPct,
    propDailyRemainingPct,
    propOverallRemainingPct,
    propDrawdownCapped,
    throttleApplied,
    adjustmentReasons,
  };
}

/**
 * Deterministic effective risk % wrapper used by helpers and tests.
 */
export function computeEffectiveRiskPct(args: {
  accountType: SupportedAccountType;
  isBinaryScan?: boolean;
  riskPerTradePct: number;
  riskProfileApplied: RiskProfile;
  riskProfileAutoDowngraded?: boolean;
  throttleActive: boolean;
  maxDailyDrawdownPct?: number | null;
  maxOverallDrawdownPct?: number | null;
  dailyDrawdownUsedPct?: number | null;
  currentOverallDrawdownPct?: number | null;
  existingExposureRiskPct?: number | null;
  pendingExposureRiskPct?: number | null;
}): number | null {
  return resolveEffectiveRiskBudget(args).effectiveRiskPct;
}

/**
 * Normalizes all persisted Trading Profile fields from `get_my_profile()` into
 * consistent prompt context and deterministic sizing inputs without hardcoding
 * any user-specific risk preference or prop-firm rule.
 */
export function buildScanProfileContext(args: {
  profile: Record<string, any> | null | undefined;
  requestedRiskProfile?: string | null;
  isBinaryScan?: boolean;
  consecutiveLossesToday: number;
  closedLosses: number;
  currentDrawdownPct: number;
  dailyDrawdownPct?: number | null;
  existingExposureRiskPct?: number | null;
  pendingExposureRiskPct?: number | null;
  throttleActive: boolean;
  throttleReason?: string | null;
  dailyRealizedLoss: number | null;
  dailyRealizedLossStatus?: "verified_logged_closes" | "missing_realized_pnl" | "unverified_no_logged_closes";
}): BuiltProfileContext {
  const profile = args.profile ?? {};
  const account_type = normalizeAccountType(profile.account_type);
  const instrument_type =
    typeof profile.instrument_type === "string" && profile.instrument_type.trim()
      ? profile.instrument_type.trim()
      : account_type === "binary"
        ? "Binary"
        : "Forex";

  const allowed_instruments = Array.isArray(profile.allowed_instruments)
    ? profile.allowed_instruments
        .map((v: unknown) => String(v ?? "").trim())
        .filter(Boolean)
    : null;

  const account_size =
    profile.account_size != null && Number.isFinite(Number(profile.account_size))
      ? Number(profile.account_size)
      : 10000;
  const current_balance =
    profile.current_balance != null && Number.isFinite(Number(profile.current_balance))
      ? Number(profile.current_balance)
      : account_size;

  const lot_sizing_mode: "automatic" | "manual" =
    profile.lot_sizing_mode === "automatic" ? "automatic" : "manual";
  const rawCurrency =
    typeof profile.account_currency === "string" && profile.account_currency.trim()
      ? profile.account_currency.trim().toUpperCase()
      : "USD";
  const account_currency = (SUPPORTED_ACCOUNT_CURRENCIES as readonly string[]).includes(rawCurrency)
    ? rawCurrency
    : normalizeAccountCurrency(rawCurrency);

  const account_hedging_mode: "hedging" | "netting" =
    profile.account_hedging_mode === "netting" ? "netting" : "hedging";
  const rawLev = Number(profile.account_leverage);
  const account_leverage =
    Number.isFinite(rawLev) && rawLev >= 1 && rawLev <= 2000 ? Math.round(rawLev) : null;

  const rawRisk =
    profile.risk_per_trade_pct != null && Number.isFinite(Number(profile.risk_per_trade_pct))
      ? Number(profile.risk_per_trade_pct)
      : 1.0;
  const risk_per_trade_pct = rawRisk > 0 ? rawRisk : 1.0;

  const user_timezone =
    typeof profile.timezone === "string" && profile.timezone.trim()
      ? profile.timezone.trim()
      : "WAT";
  const auto_post_enabled = profile.auto_post_enabled !== false;
  const prop_firm_stage =
    account_type === "prop_firm"
      ? (typeof profile.prop_firm_stage === "string" && profile.prop_firm_stage.trim()
          ? profile.prop_firm_stage.trim()
          : "Phase 1")
      : "";

  const prop_firm_rules: PropFirmRulesContext | null =
    account_type === "prop_firm"
      ? (() => {
          const targetUnit = profile.profit_target_unit === "amount" ? "amount" : "percent";
          const timeLimit = profile.no_time_limit
            ? null
            : profile.phase_time_limit_days != null && Number.isFinite(Number(profile.phase_time_limit_days))
              ? Number(profile.phase_time_limit_days)
              : null;
          return {
            firm_name:
              typeof profile.prop_firm_name === "string" && profile.prop_firm_name.trim()
                ? profile.prop_firm_name.trim()
                : null,
            stage: prop_firm_stage || null,
            account_size,
            account_currency,
            profit_target:
              profile.profit_target_value != null && Number.isFinite(Number(profile.profit_target_value))
                ? {
                    value: Number(profile.profit_target_value),
                    unit: targetUnit,
                    ...(targetUnit === "amount" ? { currency: account_currency } : {}),
                  }
                : null,
            max_daily_drawdown_pct:
              profile.max_daily_drawdown_pct != null && Number.isFinite(Number(profile.max_daily_drawdown_pct))
                ? Number(profile.max_daily_drawdown_pct)
                : null,
            max_overall_drawdown_pct:
              profile.max_overall_drawdown_pct != null && Number.isFinite(Number(profile.max_overall_drawdown_pct))
                ? Number(profile.max_overall_drawdown_pct)
                : null,
            time_limit_days: timeLimit,
            phase_time_limit_days: timeLimit,
            no_time_limit: Boolean(profile.no_time_limit),
            min_trading_days:
              profile.min_trading_days != null && Number.isFinite(Number(profile.min_trading_days))
                ? Number(profile.min_trading_days)
                : null,
            consistency_rule_cap_pct:
              profile.consistency_rule_cap_pct != null && Number.isFinite(Number(profile.consistency_rule_cap_pct))
                ? Number(profile.consistency_rule_cap_pct)
                : null,
            daily_reset_timezone:
              typeof profile.prop_firm_daily_reset_timezone === "string" &&
              profile.prop_firm_daily_reset_timezone.trim()
                ? profile.prop_firm_daily_reset_timezone.trim()
                : null,
            daily_reset_time:
              typeof profile.prop_firm_daily_reset_time === "string" &&
              profile.prop_firm_daily_reset_time.trim()
                ? profile.prop_firm_daily_reset_time.trim()
                : null,
          };
        })()
      : null;

  const lossStatus =
    args.dailyRealizedLossStatus ??
    (args.dailyRealizedLoss == null ? "unverified_no_logged_closes" : "verified_logged_closes");
  const verifiedLossAmount =
    lossStatus === "verified_logged_closes" &&
    args.dailyRealizedLoss != null &&
    Number.isFinite(args.dailyRealizedLoss)
      ? args.dailyRealizedLoss
      : null;

  const derivedDailyDdPct =
    args.dailyDrawdownPct != null && Number.isFinite(args.dailyDrawdownPct)
      ? Math.max(0, args.dailyDrawdownPct)
      : verifiedLossAmount != null && current_balance > 0
        ? Math.max(0, (verifiedLossAmount / current_balance) * 100)
        : 0;

  const riskProfile = resolveRiskProfile({
    requested: args.requestedRiskProfile ?? (profile.risk_profile as string | undefined),
    consecutiveLossesToday: args.consecutiveLossesToday,
    dailyDrawdownPct: derivedDailyDdPct,
    currentDrawdownPct: args.currentDrawdownPct,
    maxDailyDrawdownPct: prop_firm_rules?.max_daily_drawdown_pct ?? null,
  });

  const budget = resolveEffectiveRiskBudget({
    accountType: account_type,
    isBinaryScan: args.isBinaryScan,
    riskPerTradePct: risk_per_trade_pct,
    riskProfileApplied: riskProfile.applied,
    riskProfileAutoDowngraded: riskProfile.autoDowngraded,
    riskProfileNote: riskProfile.note,
    throttleActive: args.throttleActive,
    throttleReason: args.throttleReason,
    maxDailyDrawdownPct: prop_firm_rules?.max_daily_drawdown_pct ?? null,
    maxOverallDrawdownPct: prop_firm_rules?.max_overall_drawdown_pct ?? null,
    dailyDrawdownUsedPct: derivedDailyDdPct,
    currentOverallDrawdownPct: args.currentDrawdownPct,
    existingExposureRiskPct: args.existingExposureRiskPct ?? 0,
    pendingExposureRiskPct: args.pendingExposureRiskPct ?? 0,
  });

  const effective_risk_pct = budget.effectiveRiskPct;
  const isBinaryEffective = account_type === "binary" || Boolean(args.isBinaryScan);

  const requested_cash_risk =
    !isBinaryEffective && current_balance > 0
      ? Math.round(((current_balance * risk_per_trade_pct) / 100) * 100) / 100
      : null;
  const effective_cash_risk =
    effective_risk_pct != null && current_balance > 0
      ? Math.round(((current_balance * effective_risk_pct) / 100) * 100) / 100
      : null;

  const structuredProfileFields: Record<string, unknown> = {
    daily_realized_loss_usd: account_currency === "USD" ? verifiedLossAmount : null,
    daily_realized_loss: verifiedLossAmount,
    daily_realized_loss_currency: account_currency,
    daily_realized_loss_status: lossStatus,
    daily_loss_window_timezone: user_timezone,
    prop_firm_daily_reset_configured: Boolean(
      prop_firm_rules?.daily_reset_timezone || prop_firm_rules?.daily_reset_time,
    ),
    starting_balance: account_size,
    balance: current_balance,
    drawdown_pct: Math.round(Math.max(0, args.currentDrawdownPct) * 100) / 100,
    daily_drawdown_pct: Math.round(derivedDailyDdPct * 100) / 100,
    prop_daily_dd_remaining_pct: budget.propDailyRemainingPct,
    prop_overall_dd_remaining_pct: budget.propOverallRemainingPct,
    trailing_loss_streak: args.closedLosses,
    account_type,
    account_hedging_mode,
    account_leverage,
    instrument_type,
    allowed_instruments: allowed_instruments && allowed_instruments.length > 0 ? allowed_instruments : null,
    prop_firm_stage,
    account_size: String(account_size),
    current_balance: String(current_balance),
    lot_sizing_mode,
    account_currency,
    risk_pct: isBinaryEffective ? null : risk_per_trade_pct,
    risk_per_trade_pct: String(risk_per_trade_pct),
    effective_risk_pct,
    effective_cash_risk,
    effective_cash_risk_currency: effective_cash_risk != null ? account_currency : null,
    risk_profile: riskProfile.applied,
    risk_profile_requested: riskProfile.requested,
    consecutive_losses_today: args.consecutiveLossesToday,
    prop_firm_rules,
    user_timezone,
  };

  return {
    account_type,
    instrument_type,
    allowed_instruments: allowed_instruments && allowed_instruments.length > 0 ? allowed_instruments : null,
    account_size,
    current_balance,
    account_currency,
    account_hedging_mode,
    account_leverage,
    risk_per_trade_pct,
    requested_cash_risk,
    effective_risk_pct,
    effective_cash_risk,
    prop_daily_dd_remaining_pct: budget.propDailyRemainingPct,
    prop_overall_dd_remaining_pct: budget.propOverallRemainingPct,
    prop_max_allowed_risk_pct: budget.propMaxAllowedRiskPct,
    prop_drawdown_capped: budget.propDrawdownCapped,
    risk_adjustment_reasons: budget.adjustmentReasons,
    lot_sizing_mode,
    user_timezone,
    auto_post_enabled,
    riskProfile,
    prop_firm_stage,
    prop_firm_rules,
    structuredProfileFields,
  };
}

export function resolveLotSizingForScan(args: {
  isBinary: boolean;
  isManagement: boolean;
  nonActionable: boolean;
  lotSizingMode: "automatic" | "manual";
  pair: string;
  market?: string | null;
  balance: number;
  riskPct: number;
  effectiveRiskPctOverride?: number | null;
  maxAllowedRiskPct?: number | null;
  riskProfileApplied: RiskProfile;
  isPropFirm: boolean;
  throttleActive: boolean;
  accountCurrency: string;
  entry?: number | null;
  stopLoss?: number | null;
  isSell: boolean;
  entryZoneLow?: number | null;
  entryZoneHigh?: number | null;
  isPending: boolean;
  profitToAccountRate?: number | null;
  fxQuote?: LotFxRateMeta | null;
  fxRateStale?: boolean;
  brokerContractSize?: number | null;
  brokerProfitCurrency?: string | null;
  accountLeverage?: number | null;
  baseToAccountRate?: number | null;
  existingMarginUsed?: number | null;
}): {
  suggested_lot_size: number | undefined;
  suggested_lot_below_min: boolean;
  lot_sizing_note: string | null;
  actual_planned_cash_risk: number | null;
  effective_cash_risk: number | null;
  min_lot_cash_risk: number | null;
  min_lot_risk_pct: number | null;
  conversion_rate_applied: number | null;
  conversion_source: string | null;
  rate_timestamp_iso: string | null;
  unavailable_reason: string | null;
  margin_assessment: LotMarginAssessment | null;
  profit_currency: string | null;
  broker_spec_status: string | null;
} {
  const spec = resolveInstrumentCurrencySpec(args.pair, args.market, {
    brokerContractSize: args.brokerContractSize,
    brokerProfitCurrency: args.brokerProfitCurrency,
  });
  const specStatus =
    spec.contractSize != null && spec.specSource !== "unverified_cfd"
      ? `Standard ${spec.contractSize.toLocaleString("en-US")}-unit ${spec.normalizedPair} (${spec.profitCurrency ?? "?"})`
      : spec.reason ?? "Unverified broker contract spec";

  if (
    args.isBinary ||
    args.isManagement ||
    args.nonActionable ||
    args.lotSizingMode !== "automatic"
  ) {
    return {
      suggested_lot_size: undefined,
      suggested_lot_below_min: false,
      lot_sizing_note: null,
      actual_planned_cash_risk: null,
      effective_cash_risk: null,
      min_lot_cash_risk: null,
      min_lot_risk_pct: null,
      conversion_rate_applied: null,
      conversion_source: null,
      rate_timestamp_iso: null,
      unavailable_reason: null,
      margin_assessment: null,
      profit_currency: spec.profitCurrency,
      broker_spec_status: specStatus,
    };
  }

  const r = computeLotSize({
    pair: args.pair,
    market: args.market,
    balance: args.balance,
    effectiveRiskPctOverride: args.effectiveRiskPctOverride,
    riskPct: args.riskPct,
    maxAllowedRiskPct: args.maxAllowedRiskPct,
    riskProfile: args.riskProfileApplied,
    isPropFirm: args.isPropFirm,
    throttleActive: args.throttleActive,
    accountCurrency: args.accountCurrency,
    entry: args.entry,
    stopLoss: args.stopLoss,
    isSell: args.isSell,
    entryZoneLow: args.isPending ? null : args.entryZoneLow ?? null,
    entryZoneHigh: args.isPending ? null : args.entryZoneHigh ?? null,
    profitToAccountRate: args.profitToAccountRate,
    fxQuote: args.fxQuote,
    fxRateStale: args.fxRateStale,
    brokerContractSize: args.brokerContractSize,
    brokerProfitCurrency: args.brokerProfitCurrency,
    accountLeverage: args.accountLeverage,
    baseToAccountRate: args.baseToAccountRate,
    existingMarginUsed: args.existingMarginUsed,
  });

  if (r.lot != null) {
    return {
      suggested_lot_size: r.lot,
      suggested_lot_below_min: false,
      lot_sizing_note: r.explanation,
      actual_planned_cash_risk: r.actualPlannedCashRisk,
      effective_cash_risk: r.effectiveCashRisk,
      min_lot_cash_risk: r.minLotCashRisk,
      min_lot_risk_pct: r.minLotRiskPct,
      conversion_rate_applied: r.conversionRateApplied,
      conversion_source: r.conversionSource,
      rate_timestamp_iso: r.rateTimestampIso,
      unavailable_reason: r.unavailableReason,
      margin_assessment: r.marginAssessment,
      profit_currency: r.profitCurrency,
      broker_spec_status: specStatus,
    };
  }

  return {
    suggested_lot_size: undefined,
    suggested_lot_below_min: r.belowMinimum,
    lot_sizing_note: r.explanation,
    actual_planned_cash_risk: null,
    effective_cash_risk: r.effectiveCashRisk,
    min_lot_cash_risk: r.minLotCashRisk,
    min_lot_risk_pct: r.minLotRiskPct,
    conversion_rate_applied: r.conversionRateApplied,
    conversion_source: r.conversionSource,
    rate_timestamp_iso: r.rateTimestampIso,
    unavailable_reason: r.unavailableReason,
    margin_assessment: r.marginAssessment,
    profit_currency: r.profitCurrency,
    broker_spec_status: specStatus,
  };
}

function replaceConflictingRiskText(args: {
  text: string;
  effectiveRiskPct: number;
  balance: number;
  accountCurrency: string;
  accountType: SupportedAccountType;
  nonExecutableStatus?: "awaiting_confirmation" | "no_valid_setup" | null;
}): string {
  const trimmed = args.text.trim();
  if (!trimmed) return trimmed;
  // Detect explicit conflicting percentage claims like "0.9% risk" / "risk at 0.9%" / "effective risk 0.9%"
  const matches = [...trimmed.matchAll(/(\d+(?:\.\d+)?)\s*%/g)].map((m) => Number(m[1]));
  const hasRiskTerm = /\b(risk|effective|per trade|cap|capped|allocat)/i.test(trimmed);
  if (!hasRiskTerm || matches.length === 0) return trimmed;

  const pctStr = `${Number(args.effectiveRiskPct.toFixed(2))}%`;
  const cashAmount =
    args.balance > 0 ? Math.round(((args.balance * args.effectiveRiskPct) / 100) * 100) / 100 : null;
  const cashStr =
    cashAmount != null
      ? args.accountCurrency === "USD"
        ? ` ($${cashAmount.toFixed(2)})`
        : ` (${cashAmount.toFixed(2)} ${args.accountCurrency})`
      : "";

  const mismatch = matches.some(
    (pct) =>
      Number.isFinite(pct) &&
      pct > 0 &&
      pct <= 3.0 &&
      Math.abs(pct - args.effectiveRiskPct) >= 0.09,
  );
  if (!mismatch && !args.nonExecutableStatus) return trimmed;

  if (args.nonExecutableStatus) {
    const statusText =
      args.nonExecutableStatus === "awaiting_confirmation"
        ? "Awaiting confirmation — no order placed"
        : "No valid setup — no order placed";
    return `Actual planned trade risk: Not applicable (${statusText}). Configured account risk budget: ${pctStr}${cashStr}.`;
  }

  const scopeLabel =
    args.accountType === "prop_firm"
      ? "Configured prop-firm effective risk"
      : "Configured account effective risk";

  return `${scopeLabel}: ${pctStr}${cashStr}.`;
}

function clearExecutableOrderFields(out: Record<string, any>) {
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
    "direction_coherence",
  ]) {
    if (key in out) out[key] = null;
  }
  out.suggested_lot_size = undefined;
  out.risk_reward_ratio = null;
  if ("lot_size_recommendation" in out) out.lot_size_recommendation = "N/A";
  if (out.execution && typeof out.execution === "object") {
    for (const k of Object.keys(out.execution)) out.execution[k] = null;
  }
  if (out.pending_order && typeof out.pending_order === "object") {
    for (const k of Object.keys(out.pending_order)) out.pending_order[k] = null;
  }
  if (out.counter_trade && typeof out.counter_trade === "object") {
    for (const k of Object.keys(out.counter_trade)) {
      if (k !== "explanation") out.counter_trade[k] = null;
    }
  }
}

function getFlagStrings(flags: unknown): string[] {
  if (Array.isArray(flags)) return flags.map((f) => String(f ?? "").trim()).filter(Boolean);
  if (typeof flags === "string" && flags.trim()) return [flags.trim()];
  if (flags && typeof flags === "object") {
    return Object.values(flags as Record<string, unknown>)
      .flatMap((v) => (Array.isArray(v) ? v : [v]))
      .map((v) => String(v ?? "").trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * Enforces Master Prompt v39.0 confirmation and execution-threshold rules BEFORE
 * sizing, billing, persistence, and UI reconciliation:
 * - Confidence < 50 or gates_passed < 3 or WAIT authorization => WAIT (no prices)
 * - Explicit CONDITIONAL verdict/authorization or unresolved mandatory confirmation
 *   (e.g. missing structural break / displacement + `wait_for_confirmation` +
 *   IF/THEN rejection requirement before entry) => CONDITIONAL (or WAIT),
 *   clearing executable order fields and preserving `conditional_entry` + `no_entry_reason`.
 */
export function enforceMandatoryConfirmationAndVerdictRules<T extends Record<string, any>>(
  parsed: T,
  opts?: { isBinary?: boolean; isManagement?: boolean; safetyDowngraded?: boolean },
): { result: T; blockedForConfirmation: boolean; enforcedVerdict: "WAIT" | "CONDITIONAL" | null } {
  const out: Record<string, any> = parsed;
  if (opts?.isBinary || opts?.isManagement || opts?.safetyDowngraded) {
    return { result: out as T, blockedForConfirmation: false, enforcedVerdict: null };
  }

  const hasPendingOrder =
    Boolean(out.pending_order_type) &&
    typeof out.pending_entry === "number" &&
    typeof out.pending_stop_loss === "number" &&
    typeof out.pending_take_profit === "number";
  const hasLiveOrder =
    typeof out.entry === "number" &&
    typeof out.stop_loss === "number" &&
    typeof out.take_profit === "number";
  const hasAnyOrder = hasPendingOrder || hasLiveOrder;

  const execAuth = String(out.execution_authorization ?? "").trim().toLowerCase();
  const rationaleVerdict = String(out.rationale?.verdict ?? "").trim().toUpperCase();
  const confVerdict = String(out.confidence?.verdict ?? "").trim().toUpperCase();
  const explicitVerdict = rationaleVerdict || confVerdict;
  const confNum =
    out.confidence_pct != null && Number.isFinite(Number(out.confidence_pct))
      ? Number(out.confidence_pct)
      : null;
  const gatesPassedNum =
    out.gates_passed != null && Number.isFinite(Number(out.gates_passed))
      ? Number(out.gates_passed)
      : null;

  const flags = getFlagStrings(out.flags);
  const flagBlob = flags.join(" | ").toLowerCase();
  const hasPositivePendingFlag =
    /pending_order_valid|pending_order_recommended|pending_order_authorized|limit_plan_no_reaction_required/.test(
      flagBlob,
    );
  const hasExplicitWaitConfirmationFlag =
    /\bwait[_\s-]*for[_\s-]*confirmation\b|\bawaiting[_\s-]*(?:rejection[_\s-]*)?confirmation\b|\bmandatory[_\s-]*confirmation\b|\bno[_\s-]*confirmed[_\s-]*(?:break|structure|displacement)\b/.test(
      flagBlob,
    );

  const noEntryStr = typeof out.no_entry_reason === "string" ? out.no_entry_reason.trim() : "";
  const conditionalStr =
    typeof out.conditional_entry === "string" ? out.conditional_entry.trim() : "";

  const isPendingJustificationOnly =
    /\bat\s+market\b|\bresting\s+limit\b|\blimit\s+order\b|\buse\s+(?:a\s+)?limit\b|\bwait\s+for\s+(?:a\s+)?pullback\b/i.test(
      noEntryStr,
    );
  const noEntryNamesMissingBreakOrConfirmation =
    noEntryStr.length > 0 &&
    !isPendingJustificationOnly &&
    /\b(?:without|no)\s+(?:a\s+)?confirmed\s+structural\s+break|\bwithout\s+(?:an?\s+)?impulse\s+displacement|\bno\s+(?:confirmed\s+)?confirmation\b|\bconfirmation\s+required\b|\bmiddle\s+of\s+a\s+range\b|\bawaiting\s+(?:confirmation|rejection|displacement)\b/i.test(
      noEntryStr,
    );

  // 1. Explicit WAIT / sub-50% confidence / <3 gates
  if (
    isNonActionableScanResult(out) ||
    execAuth === "wait" ||
    explicitVerdict === "WAIT" ||
    (hasAnyOrder && ((confNum != null && confNum < 50) || (gatesPassedNum != null && gatesPassedNum < 3)))
  ) {
    const keepConditional =
      String(out.trade_bias ?? "").trim().toUpperCase() === "CONDITIONAL" &&
      confNum != null &&
      confNum >= 50 &&
      (gatesPassedNum == null || gatesPassedNum >= 3);
    const target = keepConditional ? "CONDITIONAL" : "WAIT";
    clearExecutableOrderFields(out);
    out.trade_bias = target;
    if (gatesPassedNum != null && gatesPassedNum < 3 && confNum != null && confNum >= 50) {
      out.confidence_pct = 45;
      out.score = typeof out.score === "number" ? Math.min(out.score, 45) : 45;
    }
    if ("execution_authorization" in out || execAuth) {
      out.execution_authorization = keepConditional ? "conditional" : "wait";
    }
    if (out.rationale && typeof out.rationale === "object") out.rationale.verdict = target;
    if (out.confidence && typeof out.confidence === "object") out.confidence.verdict = target;
    return { result: out as T, blockedForConfirmation: hasAnyOrder, enforcedVerdict: target };
  }

  // 2. Explicit CONDITIONAL or unresolved mandatory confirmation requirement on a live/pending order
  const explicitConditionalAuth =
    explicitVerdict === "CONDITIONAL" ||
    (execAuth === "conditional" && explicitVerdict !== "PENDING ORDER" && !hasPositivePendingFlag);
  const unresolvedMandatoryConfirmation =
    hasAnyOrder &&
    ((hasExplicitWaitConfirmationFlag &&
      execAuth !== "pending" &&
      explicitVerdict !== "PENDING ORDER" &&
      !hasPositivePendingFlag) ||
      (noEntryNamesMissingBreakOrConfirmation && (conditionalStr.length > 0 || execAuth !== "pending")));

  if (hasAnyOrder && (explicitConditionalAuth || unresolvedMandatoryConfirmation)) {
    const target: "CONDITIONAL" | "WAIT" = conditionalStr.length > 0 ? "CONDITIONAL" : "WAIT";
    clearExecutableOrderFields(out);
    out.trade_bias = target;
    out.execution_authorization = target === "CONDITIONAL" ? "conditional" : "wait";
    if (out.rationale && typeof out.rationale === "object") out.rationale.verdict = target;
    if (out.confidence && typeof out.confidence === "object") out.confidence.verdict = target;
    return { result: out as T, blockedForConfirmation: true, enforcedVerdict: target };
  }

  // 2b. Unpriced Lean bias paired with explicit conditional intent (e.g. Gate 3 awaiting trigger):
  // promote cleanly to CONDITIONAL so safety checks do not misclassify it as a broken live order.
  const hasConditionalFlag = /\bconditional[_\s-]*pending\b/i.test(flagBlob);
  const hasConditionalIntentOnUnpricedLean =
    !hasAnyOrder &&
    /^lean\s+(buy|sell)$/i.test(String(out.trade_bias ?? "").trim()) &&
    (confNum == null || confNum >= 50) &&
    (gatesPassedNum == null || gatesPassedNum >= 3) &&
    (conditionalStr.length > 0 ||
      explicitConditionalAuth ||
      hasExplicitWaitConfirmationFlag ||
      hasConditionalFlag);

  if (hasConditionalIntentOnUnpricedLean) {
    const target: "CONDITIONAL" | "WAIT" =
      conditionalStr.length > 0 || explicitConditionalAuth || hasConditionalFlag
        ? "CONDITIONAL"
        : "WAIT";
    clearExecutableOrderFields(out);
    out.trade_bias = target;
    out.execution_authorization = target === "CONDITIONAL" ? "conditional" : "wait";
    if (out.rationale && typeof out.rationale === "object") out.rationale.verdict = target;
    if (out.confidence && typeof out.confidence === "object") out.confidence.verdict = target;
    return { result: out as T, blockedForConfirmation: true, enforcedVerdict: target };
  }

  return { result: out as T, blockedForConfirmation: false, enforcedVerdict: null };
}

export type RiskBreakdown = {
  account_type: SupportedAccountType;
  account_currency: string;
  current_balance: number | null;
  configured_baseline_risk_pct: number | null;
  requested_cash_risk: number | null;
  selected_risk_profile: RiskProfile;
  risk_multiplier: number;
  prop_firm_baseline_capped: boolean;
  prop_drawdown_capped: boolean;
  prop_daily_dd_remaining_pct: number | null;
  prop_overall_dd_remaining_pct: number | null;
  throttle_halved: boolean;
  effective_risk_pct: number | null;
  effective_cash_risk: number | null;
  exceeds_configured_baseline: boolean;
  requires_elevated_risk_ack: boolean;
  elevated_risk_withheld?: boolean;
  actual_planned_cash_risk: number | null;
  actual_planned_cash_reward?: number | null;
  suggested_lot_size: number | null;
  suggested_lot_below_min: boolean;
  min_lot_cash_risk: number | null;
  min_lot_risk_pct: number | null;
  adjustment_reasons: string[];
  fx_conversion: {
    from?: string;
    to?: string;
    profitCurrency?: string;
    accountCurrency?: string;
    rate: number;
    provider?: string;
    source?: string;
    rate_timestamp_iso?: string | null;
    fetchedAt?: string | null;
    stale?: boolean;
  } | null;
  fx_status_message: string | null;
  broker_spec_status: string | null;
  margin_assessment: LotMarginAssessment | null;
  executable: boolean;
  execution_status: "executable" | "awaiting_confirmation" | "no_valid_setup";
};

/**
 * Reconciles contradictory AI output fields with authoritative profile/sizing state
 * AFTER normalization and safety repair, before persistence and auto-posting.
 */
export function reconcilePostNormalizationScanResult<T extends Record<string, any>>(
  parsed: T,
  ctx: {
    isBinary: boolean;
    isManagement: boolean;
    safetyDowngraded: boolean;
    profile: BuiltProfileContext;
    suggestedLotSize?: number;
    suggestedLotBelowMin?: boolean;
    lotSizingNote?: string | null;
    actualPlannedCashRisk?: number | null;
    actualPlannedCashReward?: number | null;
    elevatedRiskWithheld?: boolean;
    minLotCashRisk?: number | null;
    minLotRiskPct?: number | null;
    fxConversion?: RiskBreakdown["fx_conversion"];
    fxStatusMessage?: string | null;
    brokerSpecStatus?: string | null;
    marginAssessment?: LotMarginAssessment | null;
    closedLossesToday: number;
    throttleActive: boolean;
    dailyRealizedLossStatus?: "verified_logged_closes" | "missing_realized_pnl" | "unverified_no_logged_closes";
    openPositionsProvided?: boolean;
    requestContext?: RequestContext;
    pair?: string;
    userPositions?: readonly OpenPosition[] | null;
    verifiedChartDetection?: ChartPositionDetectionResult | null;
  },
): T {
  const out: Record<string, any> = parsed;

  if (ctx.isBinary) {
    for (const key of [
      "entry",
      "stop_loss",
      "take_profit",
      "risk_reward_ratio",
      "pending_order_type",
      "pending_entry",
      "pending_stop_loss",
      "pending_take_profit",
      "pending_lot_size",
      "pending_note",
      "suggested_lot_size",
      "entry_zone_low",
      "entry_zone_high",
      "tp1",
      "tp2",
      "tp3",
    ]) {
      if (key in out) out[key] = undefined;
    }
    return out as T;
  }

  if (ctx.isManagement) {
    return out as T;
  }

  const effectiveRequestContext: RequestContext =
    ctx.requestContext ??
    (out.request_context === "additional_entry"
      ? "additional_entry"
      : "new_entry");
  const openPosContract = applyOpenPositionAwarenessContract(out, {
    isBinary: ctx.isBinary,
    isManagement: ctx.isManagement,
    requestContext: effectiveRequestContext,
    pair: ctx.pair ?? String(out.detected_pair ?? ""),
    userPositions: ctx.userPositions,
    verifiedChartDetection: ctx.verifiedChartDetection ?? null,
    accountHedgingMode: ctx.profile.account_hedging_mode,
    accountBalance: ctx.profile.current_balance,
    accountCurrency: ctx.profile.account_currency,
    configuredRiskPerTradePct: ctx.profile.effective_risk_pct ?? ctx.profile.risk_per_trade_pct,
    maxDailyDrawdownPct: ctx.profile.prop_firm_rules?.max_daily_drawdown_pct ?? null,
    maxOverallDrawdownPct: ctx.profile.prop_firm_rules?.max_overall_drawdown_pct ?? null,
    dailyDdRemainingPct: ctx.profile.prop_daily_dd_remaining_pct,
    overallDdRemainingPct: ctx.profile.prop_overall_dd_remaining_pct,
    accountLeverage: ctx.profile.account_leverage,
  });

  enforceMandatoryConfirmationAndVerdictRules(out, {
    isBinary: ctx.isBinary,
    isManagement: ctx.isManagement,
    safetyDowngraded: ctx.safetyDowngraded,
  });

  const nonActionable = isNonActionableScanResult(out) || ctx.safetyDowngraded;
  const hasPending =
    !nonActionable &&
    Boolean(out.pending_order_type) &&
    typeof out.pending_entry === "number" &&
    typeof out.pending_stop_loss === "number" &&
    typeof out.pending_take_profit === "number";
  const hasLive =
    !nonActionable &&
    !hasPending &&
    typeof out.entry === "number" &&
    typeof out.stop_loss === "number" &&
    typeof out.take_profit === "number";

  if (nonActionable) {
    out.pending_order_type = null;
    out.pending_entry = null;
    out.pending_stop_loss = null;
    out.pending_take_profit = null;
    out.pending_lot_size = null;
    out.pending_note = null;
    out.suggested_lot_size = undefined;
  } else if (hasPending) {
    // Canonical pending-order entry rule: preserve any AI POI zone separately as
    // informational context while keeping `pending_entry` as the sole executable entry
    // so live Entry (mid) cards and Community TradeCards never conflict with SELL/BUY LIMIT.
    if (typeof out.entry_zone_low === "number" || typeof out.entry_zone_high === "number") {
      if (out.poi_zone_low == null && typeof out.entry_zone_low === "number") {
        out.poi_zone_low = out.entry_zone_low;
      }
      if (out.poi_zone_high == null && typeof out.entry_zone_high === "number") {
        out.poi_zone_high = out.entry_zone_high;
      }
      if (
        out.poi_zone_midpoint == null &&
        typeof out.poi_zone_low === "number" &&
        typeof out.poi_zone_high === "number"
      ) {
        out.poi_zone_midpoint = Math.round(((out.poi_zone_low + out.poi_zone_high) / 2) * 100) / 100;
      }
    }
    out.entry = null;
    out.entry_zone_low = null;
    out.entry_zone_high = null;
    out.no_entry_reason = null;
    if (typeof out.conditional_entry === "string" && out.conditional_entry.trim()) {
      out.conditional_entry = null;
    }
  } else if (hasLive) {
    out.no_entry_reason = null;
    if (typeof out.conditional_entry === "string" && out.conditional_entry.trim()) {
      out.conditional_entry = null;
    }
  }

  // Never preserve raw AI-guessed pending_lot_size (e.g. 0.15) that diverges from
  // deterministic account sizing.
  out.lot_sizing_mode = ctx.profile.lot_sizing_mode;
  if (ctx.profile.lot_sizing_mode === "automatic") {
    out.pending_lot_size = hasPending && ctx.suggestedLotSize != null ? ctx.suggestedLotSize : null;
  } else {
    out.pending_lot_size = null;
  }

  if (ctx.lotSizingNote) {
    out.lot_sizing_note = ctx.lotSizingNote;
  }

  if (ctx.profile.effective_risk_pct != null) {
    const isConditionalVerdict = /CONDITIONAL/i.test(String(out.trade_bias ?? ""));
    const nonExecStatus = !(hasPending || hasLive)
      ? isConditionalVerdict
        ? "awaiting_confirmation"
        : "no_valid_setup"
      : null;

    if (typeof out.risk_assessment === "string" && out.risk_assessment.trim()) {
      out.risk_assessment = replaceConflictingRiskText({
        text: out.risk_assessment,
        effectiveRiskPct: ctx.profile.effective_risk_pct,
        balance: ctx.profile.current_balance,
        accountCurrency: ctx.profile.account_currency,
        accountType: ctx.profile.account_type,
        nonExecutableStatus: nonExecStatus,
      });
    }
    if (
      ctx.profile.account_type === "prop_firm" &&
      typeof out.prop_firm_notes === "string" &&
      out.prop_firm_notes.trim()
    ) {
      out.prop_firm_notes = replaceConflictingRiskText({
        text: out.prop_firm_notes,
        effectiveRiskPct: ctx.profile.effective_risk_pct,
        balance: ctx.profile.current_balance,
        accountCurrency: ctx.profile.account_currency,
        accountType: ctx.profile.account_type,
        nonExecutableStatus: nonExecStatus,
      });
    }
  }

  if (
    (effectiveRequestContext === "additional_entry" ||
      out.execution_status === "existing_position_with_new_setup") &&
    openPosContract.additionalEntryContext?.exposure_summary
  ) {
    const summary = openPosContract.additionalEntryContext.exposure_summary;
    const prevRisk = typeof out.risk_assessment === "string" ? out.risk_assessment.trim() : "";
    if (!prevRisk.includes(summary)) {
      out.risk_assessment = prevRisk ? `${summary} ${prevRisk}` : summary;
    }
  }

  const isConditionalSetup = /CONDITIONAL/i.test(String(out.trade_bias ?? ""));
  const executableOrder = hasPending || hasLive;
  const effPct = ctx.profile.effective_risk_pct;
  const mult = RISK_PROFILE_MULTIPLIER[ctx.profile.riskProfile.applied] ?? 1;
  const configuredBaseline = ctx.profile.risk_per_trade_pct;
  const throttleWasApplied =
    ctx.throttleActive &&
    ctx.profile.riskProfile.applied !== "Safe" &&
    !ctx.profile.riskProfile.autoDowngraded;
  const requiresAck =
    ctx.profile.account_type === "personal" &&
    effPct != null &&
    (effPct > 2.0 || effPct > configuredBaseline + 1e-8);
  const withheldByServerAck = Boolean(ctx.elevatedRiskWithheld);
  if (withheldByServerAck) {
    out.suggested_lot_size = undefined;
    out.pending_lot_size = null;
  }
  const resolvedOrderRr = (() => {
    const e = hasPending ? Number(out.pending_entry) : Number(out.entry);
    const s = hasPending ? Number(out.pending_stop_loss) : Number(out.stop_loss);
    const t = hasPending
      ? Number(out.pending_take_profit)
      : Number(out.take_profit ?? out.tp2);
    if (
      Number.isFinite(e) &&
      Number.isFinite(s) &&
      Number.isFinite(t) &&
      Math.abs(e - s) > 0
    ) {
      return Math.abs(t - e) / Math.abs(e - s);
    }
    const r = Number(out.risk_reward_ratio);
    return Number.isFinite(r) && r > 0 ? r : null;
  })();
  const computedPlannedReward =
    withheldByServerAck || !executableOrder
      ? null
      : typeof ctx.actualPlannedCashReward === "number" && Number.isFinite(ctx.actualPlannedCashReward)
        ? ctx.actualPlannedCashReward
        : typeof ctx.actualPlannedCashRisk === "number" &&
            Number.isFinite(ctx.actualPlannedCashRisk) &&
            resolvedOrderRr != null
          ? Math.round(ctx.actualPlannedCashRisk * resolvedOrderRr * 100) / 100
          : null;
  const normalizedFxConv = ctx.fxConversion
    ? {
        from: ctx.fxConversion.from ?? ctx.fxConversion.profitCurrency,
        to: ctx.fxConversion.to ?? ctx.fxConversion.accountCurrency,
        profitCurrency: ctx.fxConversion.profitCurrency ?? ctx.fxConversion.from,
        accountCurrency: ctx.fxConversion.accountCurrency ?? ctx.fxConversion.to,
        rate: ctx.fxConversion.rate,
        provider: ctx.fxConversion.provider ?? ctx.fxConversion.source,
        source: ctx.fxConversion.source ?? ctx.fxConversion.provider,
        rate_timestamp_iso:
          ctx.fxConversion.rate_timestamp_iso ?? ctx.fxConversion.fetchedAt ?? null,
        fetchedAt: ctx.fxConversion.fetchedAt ?? ctx.fxConversion.rate_timestamp_iso ?? null,
        stale: Boolean(ctx.fxConversion.stale),
      }
    : null;
  const riskBreakdown: RiskBreakdown = {
    account_type: ctx.profile.account_type,
    account_currency: ctx.profile.account_currency,
    current_balance: ctx.profile.current_balance,
    configured_baseline_risk_pct: configuredBaseline,
    requested_cash_risk: ctx.profile.requested_cash_risk ?? null,
    selected_risk_profile: ctx.profile.riskProfile.applied,
    risk_multiplier: mult,
    prop_firm_baseline_capped: Boolean(ctx.profile.prop_drawdown_capped),
    prop_drawdown_capped: Boolean(ctx.profile.prop_drawdown_capped),
    prop_daily_dd_remaining_pct: ctx.profile.prop_daily_dd_remaining_pct ?? null,
    prop_overall_dd_remaining_pct: ctx.profile.prop_overall_dd_remaining_pct ?? null,
    throttle_halved: throttleWasApplied,
    effective_risk_pct: effPct,
    effective_cash_risk: ctx.profile.effective_cash_risk,
    exceeds_configured_baseline:
      executableOrder &&
      effPct != null &&
      effPct > configuredBaseline + 1e-8,
    requires_elevated_risk_ack: executableOrder && (requiresAck || effPct != null && effPct > configuredBaseline + 1e-8),
    elevated_risk_withheld: executableOrder && withheldByServerAck,
    actual_planned_cash_risk:
      executableOrder && !withheldByServerAck ? (ctx.actualPlannedCashRisk ?? null) : null,
    actual_planned_cash_reward: computedPlannedReward,
    suggested_lot_size:
      executableOrder && !withheldByServerAck ? (ctx.suggestedLotSize ?? null) : null,
    suggested_lot_below_min: !withheldByServerAck && Boolean(ctx.suggestedLotBelowMin),
    min_lot_cash_risk: executableOrder ? (ctx.minLotCashRisk ?? null) : null,
    min_lot_risk_pct: executableOrder ? (ctx.minLotRiskPct ?? null) : null,
    adjustment_reasons: ctx.profile.risk_adjustment_reasons ?? [],
    fx_conversion: normalizedFxConv,
    fx_status_message: ctx.fxStatusMessage ?? null,
    broker_spec_status: ctx.brokerSpecStatus ?? null,
    margin_assessment: executableOrder && !withheldByServerAck ? (ctx.marginAssessment ?? null) : null,
    executable: executableOrder,
    execution_status: executableOrder
      ? "executable"
      : isConditionalSetup
        ? "awaiting_confirmation"
        : "no_valid_setup",
  };
  out.risk_breakdown = riskBreakdown;

  if (
    (effectiveRequestContext === "additional_entry" ||
      out.execution_status === "existing_position_with_new_setup") &&
    out.execution_status !== "reused_position_levels_blocked"
  ) {
    const dirRaw = [
      out.pending_order_type,
      out.entry_order_type,
      out.market_opportunity?.order_type,
      out.market_opportunity?.bias,
      out.trade_bias,
    ]
      .filter((v) => typeof v === "string" && v.trim())
      .join(" ")
      .toLowerCase();
    const intendedDir: "Buy" | "Sell" | null = /\b(?:sell|short|bear)\b/.test(dirRaw)
      ? "Sell"
      : /\b(?:buy|long|bull)\b/.test(dirRaw)
        ? "Buy"
        : null;
    const propEntry = hasPending
      ? (typeof out.pending_entry === "number" ? out.pending_entry : null)
      : (typeof out.entry === "number" ? out.entry : null);
    const propSl = hasPending
      ? (typeof out.pending_stop_loss === "number" ? out.pending_stop_loss : null)
      : (typeof out.stop_loss === "number" ? out.stop_loss : null);
    const propLot = hasPending
      ? (typeof out.pending_lot_size === "number" ? out.pending_lot_size : typeof out.user_lot_size === "number" ? out.user_lot_size : null)
      : (typeof out.suggested_lot_size === "number" ? out.suggested_lot_size : typeof out.user_lot_size === "number" ? out.user_lot_size : null);
    out.additional_entry_context = buildAdditionalEntryExposureContext({
      pair: ctx.pair ?? String(out.detected_pair ?? ""),
      userPositions: ctx.userPositions,
      chartPositions: openPosContract.detectedPositions,
      intendedDirection: intendedDir,
      proposedOrderType: out.pending_order_type ?? out.entry_order_type ?? null,
      proposedEntry: propEntry,
      proposedSl: propSl,
      proposedLotSize: propLot,
      proposedPlannedCashRisk: executableOrder ? (ctx.actualPlannedCashRisk ?? null) : null,
      accountBalance: ctx.profile.current_balance,
      accountCurrency: ctx.profile.account_currency,
      configuredRiskPerTradePct: effPct ?? configuredBaseline,
      accountHedgingMode: ctx.profile.account_hedging_mode,
      maxDailyDrawdownPct: ctx.profile.prop_firm_rules?.max_daily_drawdown_pct ?? null,
      maxOverallDrawdownPct: ctx.profile.prop_firm_rules?.max_overall_drawdown_pct ?? null,
      dailyDdRemainingPct: ctx.profile.prop_daily_dd_remaining_pct,
      overallDdRemainingPct: ctx.profile.prop_overall_dd_remaining_pct,
      accountLeverage: ctx.profile.account_leverage,
      profitToAccountRate: ctx.fxConversion?.rate ?? null,
    });
  }

  // Reconcile AI-echoed account_automation summary so it reflects actual
  // account currency, balance, drawdown, and real closed-loss count.
  if (out.account_automation && typeof out.account_automation === "object" && !Array.isArray(out.account_automation)) {
    const balStr = formatAccountMoney(ctx.profile.current_balance, ctx.profile.account_currency);
    out.account_automation = {
      ...out.account_automation,
      balance: balStr,
      account_currency: ctx.profile.account_currency,
      account_type: ctx.profile.account_type === "prop_firm" ? "Prop Firm" : "Personal",
      ...(ctx.profile.account_type === "prop_firm"
        ? { active_phase: ctx.profile.prop_firm_stage || "Phase 1" }
        : { active_phase: null }),
      daily_losses_used: `${ctx.closedLossesToday} closed ${ctx.closedLossesToday === 1 ? "loss" : "losses"} today${ctx.dailyRealizedLossStatus === "missing_realized_pnl" ? " (realized P&L unrecorded)" : ""}`,
    };
  }

  out.total_open_positions_context = sanitizeUnknownBrokerPositionsContext(
    out.total_open_positions_context,
    {
      openPositionsProvided: Boolean(ctx.openPositionsProvided),
      detectedPosition: openPosContract.detectedPosition,
    },
  );

  if (out.throttle && typeof out.throttle === "object" && !Array.isArray(out.throttle)) {
    out.throttle = {
      ...out.throttle,
      active: throttleWasApplied,
    };
  }

  return out as T;
}

export function canAutoPostScanResult(args: {
  autoPostEnabled: boolean;
  binaryResult: boolean;
  safetyDowngraded: boolean;
  parsed: Record<string, any>;
  actionable: boolean;
  hasPending: boolean;
  gateTally: { total: number; ratio: number };
  liveThreshold: number;
  pendingThreshold: number;
}): { live: boolean; pending: boolean } {
  if (!args.autoPostEnabled || args.binaryResult || args.safetyDowngraded) {
    return { live: false, pending: false };
  }
  if (args.parsed.invalidation_triggered || args.parsed.hard_block_triggered) {
    return { live: false, pending: false };
  }
  if (isOpenPositionAdvisoryResult(args.parsed)) {
    return { live: false, pending: false };
  }
  if (
    (args.parsed.request_context === "additional_entry" ||
      args.parsed.execution_status === "existing_position_with_new_setup") &&
    args.parsed.additional_entry_context?.has_verified_position_context !== true
  ) {
    return { live: false, pending: false };
  }
  if (isNonActionableScanResult(args.parsed)) {
    return { live: false, pending: false };
  }
  if (args.gateTally.total <= 0) {
    return { live: false, pending: false };
  }
  const live = args.actionable && args.gateTally.ratio >= args.liveThreshold;
  const pending = !args.actionable && args.hasPending && args.gateTally.ratio >= args.pendingThreshold;
  return { live, pending };
}

export function extractBrokerPositionTicket(source?: {
  ticket?: unknown;
  label?: unknown;
} | null): string | null {
  if (!source) return null;
  if (typeof source.ticket === "string" && source.ticket.trim()) {
    const clean = source.ticket.trim().replace(/^#/, "");
    if (/^[A-Za-z0-9_-]{5,}$/.test(clean)) return clean;
  }
  if (typeof source.label === "string" && source.label.trim()) {
    const match = source.label.match(/#([0-9]{5,})\b/);
    if (match?.[1]) return match[1];
  }
  return null;
}

/**
 * Strictly isolates management history: heuristic similarity (symbol, direction,
 * entry, lot size, SL/TP, or a 72h time window) is NOT proof of unique broker
 * position identity. Whenever authoritative ticket/trade identity cannot be
 * verified on both current and historical records, returns [] (omits previous_actions).
 */
export function filterMatchingOpenPositionHistory(
  rows: readonly Record<string, any>[],
  current?: {
    verifiedPositionTicket?: string | null;
    explicitTradeId?: string | null;
    sl?: number | null;
    tp?: number | null;
  },
): { action: string; at: string; new_sl: number | null }[] {
  const curTicket = current?.verifiedPositionTicket?.trim() || null;
  const curTradeId = current?.explicitTradeId?.trim() || null;
  if (!curTicket && !curTradeId) {
    return [];
  }

  const currentSl =
    typeof current?.sl === "number" && Number.isFinite(current.sl) ? current.sl : null;
  const currentTp =
    typeof current?.tp === "number" && Number.isFinite(current.tp) ? current.tp : null;

  const out: { action: string; at: string; new_sl: number | null }[] = [];
  for (const row of rows) {
    if (!row) continue;
    if (row.closed_at != null && String(row.closed_at).trim() !== "") break;

    const rowTicket = extractBrokerPositionTicket({
      ticket: row.position_ticket ?? row.open_position?.ticket,
      label: row.open_position?.label,
    });
    const rowId = typeof row.id === "string" ? row.id.trim() : null;
    const matchesByTicket = Boolean(curTicket && rowTicket && curTicket === rowTicket);
    const matchesByTradeId = Boolean(curTradeId && rowId && curTradeId === rowId);
    if (!matchesByTicket && !matchesByTradeId) {
      continue;
    }

    const rowTp =
      row.tp != null && Number.isFinite(Number(row.tp)) ? Number(row.tp) : null;
    if (currentTp != null && rowTp != null && Math.abs(currentTp - rowTp) > 1e-6) {
      continue;
    }

    const rowSl =
      row.sl != null && Number.isFinite(Number(row.sl)) ? Number(row.sl) : null;
    const rowNewSl =
      row.management_new_sl != null && Number.isFinite(Number(row.management_new_sl))
        ? Number(row.management_new_sl)
        : null;
    if (
      currentSl != null &&
      rowSl != null &&
      Math.abs(currentSl - rowSl) > 1e-6 &&
      (rowNewSl == null || Math.abs(currentSl - rowNewSl) > 1e-6)
    ) {
      continue;
    }

    if (row.management_action) {
      out.push({
        action: String(row.management_action),
        at: String(row.created_at),
        new_sl: rowNewSl,
      });
    }
  }

  return out;
}

export type RiskAcknowledgementState = {
  fingerprint: string;
  accountType: SupportedAccountType;
  riskPerTradePct: number;
  riskProfile: RiskProfile;
  effectiveRiskPct: number;
  acknowledgedAt: string;
};

const RISK_ACK_STORAGE_PREFIX = "njikotrade:higher-risk-ack:";

function roundRiskAckPct(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Computes whether the user's selected risk profile scales effective risk above
 * their configured Risk / trade % baseline, and builds a canonical fingerprint
 * so acknowledgement persists across ordinary scans until settings materially change.
 */
export function buildRiskAcknowledgementSpec(args: {
  accountType?: unknown;
  riskPerTradePct: unknown;
  riskProfile?: unknown;
}): {
  required: boolean;
  reason: "aggressive_multiplier" | "personal_above_2pct" | null;
  fingerprint: string | null;
  accountType: SupportedAccountType;
  riskPerTradePct: number;
  riskProfile: RiskProfile;
  effectiveRiskPct: number | null;
} {
  const accountType = normalizeAccountType(args.accountType);
  const riskProfile = resolveRiskProfile({
    requested: typeof args.riskProfile === "string" ? args.riskProfile : undefined,
  }).applied;
  const rawPct = Number(args.riskPerTradePct);
  const riskPerTradePct =
    Number.isFinite(rawPct) && rawPct > 0 ? roundRiskAckPct(rawPct) : 0;
  const effectiveRiskPct =
    riskPerTradePct > 0
      ? computeEffectiveRiskPct({
          accountType,
          riskPerTradePct,
          riskProfileApplied: riskProfile,
          throttleActive: false,
        })
      : null;

  const isAggressiveElevated = riskProfile === "Aggressive" && effectiveRiskPct != null && effectiveRiskPct > riskPerTradePct;
  const isPersonalAbove2 = accountType === "personal" && effectiveRiskPct != null && effectiveRiskPct > 2.0;
  const required =
    accountType !== "binary" &&
    riskPerTradePct > 0 &&
    effectiveRiskPct != null &&
    (isPersonalAbove2 || isAggressiveElevated);

  const reason: "aggressive_multiplier" | "personal_above_2pct" | null = !required
    ? null
    : isAggressiveElevated
      ? "aggressive_multiplier"
      : "personal_above_2pct";

  const fingerprint = required
    ? `${accountType}|${riskPerTradePct}|${riskProfile}|${effectiveRiskPct}`
    : null;

  return {
    required,
    reason,
    fingerprint,
    accountType,
    riskPerTradePct,
    riskProfile,
    effectiveRiskPct,
  };
}

export function hasMatchingRiskAcknowledgement(
  stored: RiskAcknowledgementState | null | undefined,
  spec: ReturnType<typeof buildRiskAcknowledgementSpec>,
): boolean {
  if (!spec.required || !spec.fingerprint) return true;
  if (!stored || typeof stored.fingerprint !== "string") return false;
  return stored.fingerprint === spec.fingerprint;
}

function resolveRiskAckStorageKey(userId?: string | null): string {
  const suffix = typeof userId === "string" && userId.trim() ? userId.trim() : "anonymous";
  return `${RISK_ACK_STORAGE_PREFIX}${suffix}`;
}

export function loadRiskAcknowledgement(
  userId?: string | null,
): RiskAcknowledgementState | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    const raw = window.localStorage.getItem(resolveRiskAckStorageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RiskAcknowledgementState>;
    if (
      !parsed ||
      typeof parsed.fingerprint !== "string" ||
      typeof parsed.riskPerTradePct !== "number" ||
      typeof parsed.effectiveRiskPct !== "number"
    ) {
      return null;
    }
    return parsed as RiskAcknowledgementState;
  } catch {
    return null;
  }
}

export function saveRiskAcknowledgement(
  userId: string | null | undefined,
  spec: ReturnType<typeof buildRiskAcknowledgementSpec>,
): RiskAcknowledgementState | null {
  if (!spec.required || !spec.fingerprint || spec.effectiveRiskPct == null) {
    return null;
  }
  const state: RiskAcknowledgementState = {
    fingerprint: spec.fingerprint,
    accountType: spec.accountType,
    riskPerTradePct: spec.riskPerTradePct,
    riskProfile: spec.riskProfile,
    effectiveRiskPct: spec.effectiveRiskPct,
    acknowledgedAt: new Date().toISOString(),
  };
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(resolveRiskAckStorageKey(userId), JSON.stringify(state));
    }
  } catch {
    // Ignore storage quota/privacy-mode errors; caller state still reflects confirmation.
  }
  return state;
}
