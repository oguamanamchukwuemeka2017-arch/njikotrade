import {
  formatAccountMoney,
  normalizeAccountCurrency,
  resolveInstrumentCurrencySpec,
  resolveSelfDerivedProfitToAccountRate,
} from "@/lib/currency-support";

/**
 * Single source of truth for multi-currency CFD/Forex lot sizing and margin
 * feasibility. Always floors down to broker 0.01 step — NEVER rounds up above
 * the authorized risk budget, and NEVER treats non-USD balances as USD.
 */

/** Value of a 1.00 price move per 1.00 standard lot, expressed in the instrument's PROFIT currency. */
export function pointValuePerLot(pair: string, market?: string | null): number | null {
  const spec = resolveInstrumentCurrencySpec(pair, market);
  if (spec.specSource === "unverified_cfd" || spec.contractSize == null) {
    return null;
  }
  return spec.contractSize;
}

export const PROFILE_MULTIPLIER = { Safe: 0.5, Balanced: 1, Aggressive: 1.5, Custom: 1 } as const;
export type LotRiskProfile = keyof typeof PROFILE_MULTIPLIER;

export type LotFxRateMeta = {
  rate: number;
  from: string;
  to: string;
  provider?: string;
  rateTimestampIso?: string | null;
  fresh?: boolean;
  indicative?: boolean;
};

export type LotUnavailableReason =
  | "non_usd_missing_fx_rate"
  | "stale_fx_rate"
  | "unverified_instrument_spec"
  | "below_minimum_lot"
  | "prop_drawdown_exhausted"
  | "invalid_inputs";

export type LotSizeInput = {
  pair: string;
  market?: string | null;
  /** Account balance in `accountCurrency`. */
  balance?: number | null;
  /** Final authorized effective risk % (when caller already enforced caps/multipliers/prop DD). */
  effectiveRiskPctOverride?: number | null;
  /** Baseline configured risk % when `effectiveRiskPctOverride` is omitted. */
  riskPct?: number | null;
  riskProfile?: LotRiskProfile | string | null;
  /** Legacy flag retained for direct callers; prop cap should come via `effectiveRiskPctOverride` or prop budget. */
  isPropFirm?: boolean;
  /** Explicit remaining prop drawdown cap % in account equity/balance terms. */
  maxAllowedRiskPct?: number | null;
  throttleActive?: boolean;
  accountCurrency?: string | null;
  /** Live entry, or pending trigger price for resting orders. */
  entry?: number | null;
  stopLoss?: number | null;
  isSell?: boolean;
  entryZoneLow?: number | null;
  entryZoneHigh?: number | null;
  /** Live conversion rate: 1 unit of instrument profit currency -> X units of `accountCurrency`. */
  profitToAccountRate?: number | null;
  /** Optional structured rate metadata including freshness timestamp/status. */
  fxQuote?: LotFxRateMeta | null;
  /** Explicitly flag that FX lookup ran and failed due to stale timestamp. */
  fxRateStale?: boolean;
  /** Optional broker-specific overrides when verified on user account. */
  brokerContractSize?: number | null;
  brokerProfitCurrency?: string | null;
  /** Optional account leverage (e.g. 100 for 1:100) for margin feasibility check. */
  accountLeverage?: number | null;
  /** Optional conversion rate: 1 unit of instrument base currency -> X units of `accountCurrency` for notional margin check. */
  baseToAccountRate?: number | null;
  /** Existing used margin in `accountCurrency` if known. */
  existingMarginUsed?: number | null;
};

export type LotMarginAssessment = {
  estimatedRequiredMargin: number | null;
  availableBalanceForMargin: number | null;
  leverageAssumed: number;
  leverageExplicit: boolean;
  sufficient: boolean | null;
  note: string | null;
};

export type LotSizeResult = {
  /** Lot rounded strictly DOWN to 0.01, or null when withheld or below 0.01. */
  lot: number | null;
  /** True when `raw_lot < 0.01` under the authorized budget. */
  belowMinimum: boolean;
  accountCurrency: string;
  profitCurrency: string | null;
  conversionRateApplied: number | null;
  conversionSource: string | null;
  rateTimestampIso: string | null;
  effectiveRiskPct: number | null;
  effectiveCashRisk: number | null;
  actualPlannedCashRisk: number | null;
  minLotCashRisk: number | null;
  minLotRiskPct: number | null;
  unavailableReason: LotUnavailableReason | null;
  explanation: string | null;
  marginAssessment: LotMarginAssessment | null;
};

export const MAX_AUTOMATIC_LOT_RISK_PCT = 10;

function resolveEffectivePctFromInput(i: LotSizeInput): number | null {
  if (
    typeof i.effectiveRiskPctOverride === "number" &&
    Number.isFinite(i.effectiveRiskPctOverride)
  ) {
    return i.effectiveRiskPctOverride >= 0
      ? Math.min(i.effectiveRiskPctOverride, MAX_AUTOMATIC_LOT_RISK_PCT)
      : null;
  }
  const riskPct = Number(i.riskPct);
  if (!Number.isFinite(riskPct) || riskPct <= 0) return null;
  const profileKey = String(i.riskProfile ?? "Balanced").trim() as LotRiskProfile;
  const mult = profileKey in PROFILE_MULTIPLIER ? PROFILE_MULTIPLIER[profileKey] : 1;
  let effectivePct = riskPct * mult;
  if (i.throttleActive) effectivePct /= 2;
  effectivePct = Math.min(effectivePct, MAX_AUTOMATIC_LOT_RISK_PCT);
  if (
    typeof i.maxAllowedRiskPct === "number" &&
    Number.isFinite(i.maxAllowedRiskPct) &&
    i.maxAllowedRiskPct >= 0
  ) {
    effectivePct = Math.min(effectivePct, i.maxAllowedRiskPct);
  }
  return effectivePct;
}

export function computeLotSize(i: LotSizeInput): LotSizeResult {
  const accountCurrency = normalizeAccountCurrency(i.accountCurrency);
  const spec = resolveInstrumentCurrencySpec(i.pair, i.market, {
    brokerContractSize: i.brokerContractSize,
    brokerProfitCurrency: i.brokerProfitCurrency,
  });

  const empty = (
    reason: LotUnavailableReason | null = "invalid_inputs",
    explanation: string | null = null,
  ): LotSizeResult => ({
    lot: null,
    belowMinimum: reason === "below_minimum_lot",
    accountCurrency,
    profitCurrency: spec.profitCurrency,
    conversionRateApplied: null,
    conversionSource: null,
    rateTimestampIso: null,
    effectiveRiskPct: null,
    effectiveCashRisk: null,
    actualPlannedCashRisk: null,
    minLotCashRisk: null,
    minLotRiskPct: null,
    unavailableReason: reason,
    explanation,
    marginAssessment: null,
  });

  if (spec.contractSize == null || spec.specSource === "unverified_cfd" || !spec.profitCurrency) {
    return empty(
      "unverified_instrument_spec",
      spec.reason ??
        `Automatic lot sizing unavailable for ${spec.normalizedPair || i.pair} because broker contract size / tick value is unverified.`,
    );
  }

  const entry = typeof i.entry === "number" && Number.isFinite(i.entry) && i.entry > 0 ? i.entry : null;
  const sl = typeof i.stopLoss === "number" && Number.isFinite(i.stopLoss) && i.stopLoss > 0 ? i.stopLoss : null;
  if (entry == null || sl == null) return empty("invalid_inputs", null);

  const balance = Number(i.balance);
  if (!Number.isFinite(balance) || balance <= 0) return empty("invalid_inputs", null);

  const effectivePct = resolveEffectivePctFromInput(i);
  if (effectivePct == null) return empty("invalid_inputs", null);
  if (effectivePct <= 0) {
    return {
      ...empty(
        "prop_drawdown_exhausted",
        "Permitted risk budget is 0.00% under active drawdown limits — no automatic lot can be authorized.",
      ),
      effectiveRiskPct: 0,
      effectiveCashRisk: 0,
    };
  }

  // Worst fill: zone high for buys, zone low for sells; fall back to entry.
  const lo = typeof i.entryZoneLow === "number" && Number.isFinite(i.entryZoneLow) ? i.entryZoneLow : entry;
  const hi = typeof i.entryZoneHigh === "number" && Number.isFinite(i.entryZoneHigh) ? i.entryZoneHigh : entry;
  const worstFill = i.isSell ? Math.min(lo, hi) : Math.max(lo, hi);
  const stopDistance = Math.abs(worstFill - sl);
  if (stopDistance <= 0) return empty("invalid_inputs", null);

  // Resolve conversion: 1 profitCurrency -> N accountCurrency
  const selfRate = resolveSelfDerivedProfitToAccountRate({
    profitCurrency: spec.profitCurrency,
    baseCurrency: spec.baseCurrency,
    quoteCurrency: spec.quoteCurrency,
    accountCurrency,
    referencePrice: worstFill,
  });

  if (i.fxRateStale || (i.fxQuote && i.fxQuote.fresh === false)) {
    return {
      ...empty(
        "stale_fx_rate",
        `Exchange rate ${spec.profitCurrency}->${accountCurrency} is stale — automatic lot sizing withheld rather than estimating.`,
      ),
      effectiveRiskPct: Math.round(effectivePct * 10000) / 10000,
      effectiveCashRisk: Math.round(((balance * effectivePct) / 100) * 100) / 100,
    };
  }

  let convRate: number | null = null;
  let convSource: string | null = null;
  let rateTimestampIso: string | null = null;

  if (selfRate) {
    convRate = selfRate.rate;
    convSource = selfRate.source;
  } else if (i.fxQuote && Number.isFinite(i.fxQuote.rate) && i.fxQuote.rate > 0) {
    convRate = i.fxQuote.rate;
    convSource = i.fxQuote.provider ?? "live_fx";
    rateTimestampIso = i.fxQuote.rateTimestampIso ?? null;
  } else if (typeof i.profitToAccountRate === "number" && Number.isFinite(i.profitToAccountRate) && i.profitToAccountRate > 0) {
    convRate = i.profitToAccountRate;
    convSource = "live_fx";
  }

  const effectiveCashRisk = Math.round(((balance * effectivePct) / 100) * 100) / 100;

  if (convRate == null) {
    return {
      ...empty(
        "non_usd_missing_fx_rate",
        `Live ${spec.profitCurrency}->${accountCurrency} conversion rate is unavailable — automatic lot sizing withheld cleanly (never estimated 1:1).`,
      ),
      effectiveRiskPct: Math.round(effectivePct * 10000) / 10000,
      effectiveCashRisk,
    };
  }

  const riskPerLotInAcct = stopDistance * spec.contractSize * convRate;
  if (!Number.isFinite(riskPerLotInAcct) || riskPerLotInAcct <= 0) {
    return empty("invalid_inputs", null);
  }

  const minLotCashRisk = Math.round(0.01 * riskPerLotInAcct * 100) / 100;
  const minLotRiskPct = Math.round(((minLotCashRisk / balance) * 100) * 100) / 100;
  const cashRisk = (balance * effectivePct) / 100;
  const raw = cashRisk / riskPerLotInAcct;
  if (!Number.isFinite(raw) || raw <= 0) return empty("invalid_inputs", null);

  const lot = Math.floor(raw * 100 + 1e-9) / 100; // Strict floor down to 0.01 step (1e-9 ULP guard prevents 54.99999999999999 -> 54)

  const buildMargin = (checkLot: number): LotMarginAssessment | null => {
    const leverageExplicit =
      typeof i.accountLeverage === "number" &&
      Number.isFinite(i.accountLeverage) &&
      i.accountLeverage >= 1;
    const leverage = leverageExplicit ? Number(i.accountLeverage) : 100;
    const baseRate =
      spec.baseCurrency === accountCurrency
        ? 1
        : spec.quoteCurrency === accountCurrency
          ? worstFill
          : typeof i.baseToAccountRate === "number" && Number.isFinite(i.baseToAccountRate) && i.baseToAccountRate > 0
            ? i.baseToAccountRate
            : spec.profitCurrency === spec.quoteCurrency
              ? worstFill * convRate!
              : null;
    if (baseRate == null) {
      return {
        estimatedRequiredMargin: null,
        availableBalanceForMargin: balance,
        leverageAssumed: leverage,
        leverageExplicit,
        sufficient: null,
        note: "Margin requirement cannot be estimated without a base-to-account conversion rate.",
      };
    }
    const notionalAcct = checkLot * spec.contractSize! * baseRate;
    const reqMargin = Math.round((notionalAcct / leverage) * 100) / 100;
    const freeMargin = Math.max(0, Math.round((balance - Math.max(0, Number(i.existingMarginUsed ?? 0))) * 100) / 100);
    const sufficient = reqMargin <= freeMargin;
    return {
      estimatedRequiredMargin: reqMargin,
      availableBalanceForMargin: freeMargin,
      leverageAssumed: leverage,
      leverageExplicit,
      sufficient,
      note: sufficient
        ? leverageExplicit
          ? null
          : `Estimated at 1:${leverage} illustrative leverage; verify your broker's margin rate.`
        : `Estimated required margin (${formatAccountMoney(reqMargin, accountCurrency)} at 1:${leverage}${leverageExplicit ? "" : " illustrative leverage"}) exceeds available balance (${formatAccountMoney(freeMargin, accountCurrency)}).`,
    };
  };

  if (lot < 0.01) {
    const minMargin = buildMargin(0.01);
    const marginSuffix = minMargin?.sufficient === false ? ` ${minMargin.note}` : "";
    return {
      lot: null,
      belowMinimum: true,
      accountCurrency,
      profitCurrency: spec.profitCurrency,
      conversionRateApplied: convRate,
      conversionSource: convSource,
      rateTimestampIso,
      effectiveRiskPct: Math.round(effectivePct * 10000) / 10000,
      effectiveCashRisk,
      actualPlannedCashRisk: null,
      minLotCashRisk,
      minLotRiskPct,
      unavailableReason: "below_minimum_lot",
      explanation: `Minimum 0.01 lot risks ${formatAccountMoney(minLotCashRisk, accountCurrency)} (${minLotRiskPct}% of balance), exceeding your ${formatAccountMoney(effectiveCashRisk, accountCurrency)} (${Math.round(effectivePct * 100) / 100}%) budget — never rounded up.${marginSuffix}`,
      marginAssessment: minMargin,
    };
  }

  const actualPlannedCashRisk = Math.round(lot * riskPerLotInAcct * 100) / 100;
  const marginAssessment = buildMargin(lot);

  return {
    lot,
    belowMinimum: false,
    accountCurrency,
    profitCurrency: spec.profitCurrency,
    conversionRateApplied: convRate,
    conversionSource: convSource,
    rateTimestampIso,
    effectiveRiskPct: Math.round(effectivePct * 10000) / 10000,
    effectiveCashRisk,
    actualPlannedCashRisk,
    minLotCashRisk,
    minLotRiskPct,
    unavailableReason: null,
    explanation:
      marginAssessment?.sufficient === false ? marginAssessment.note : null,
    marginAssessment,
  };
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
  accountCurrency?: string | null;
  profitToAccountRate?: number | null;
}): number | null {
  const r = computeLotSize({
    pair: args.pair,
    market: args.market,
    balance: args.accountSize,
    riskPct: args.riskPct,
    entry: args.entry,
    stopLoss: args.sl,
    accountCurrency: args.accountCurrency,
    profitToAccountRate: args.profitToAccountRate,
  });
  return r.lot;
}
