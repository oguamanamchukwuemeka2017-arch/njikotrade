export const TRADE_TYPE_COSTS: Record<string, number> = {
  Single: 100,
  Scalp: 60,
  Swing: 140,
  Position: 200,
  // Binary options (Quotex, IQ Option, Expert Option, Pocket Option) — a pure
  // directional call with no SL/TP, priced like a Scalp.
  Binary: 60,
};

/** Hard cap on the stake a binary result is allowed to suggest. */
export const BINARY_MAX_INVEST_PCT = 2;

export const BINARY_RISK_NOTE =
  "Binary trading carries high risk — never invest more than 2% per trade";

/**
 * Binary contracts are never allowed to expire sooner than this. Platform
 * timers (and the model's own suggestion) are clamped up to it.
 */
export const MIN_BINARY_EXPIRY_MINUTES = 3;

/**
 * Recommended expiry window for a binary contract, derived from the chart
 * timeframe. Binary platforms trade the next 1-3 candles, so the expiry is a
 * small multiple of the candle length.
 */
export function binaryExpiryLabel(timeframe?: string | null) {
  const tf = (timeframe ?? "").trim().toUpperCase().replace(/\s/g, "");
  const map: Record<string, string> = {
    M1: "3 mins",
    M2: "3 mins",
    M3: "3 mins",
    M5: "5 mins",
    M15: "15 mins",
    M30: "30 mins",
    H1: "60 mins",
    H4: "240 mins",
    D1: "1440 mins",
  };
  return map[tf] ?? map[tf.replace(/^(\d+)(M|H|D)$/, "$2$1")] ?? "5–10 mins";
}

/**
 * Parse the expiry timer printed on a binary platform (Quotex, IQ Option,
 * Expert Option, Pocket Option) into minutes. Accepts "00:01:00", "1 min",
 * "M5", "2 hours", "90s".
 */
export function parseBinaryTimerMinutes(timer?: string | null): number | null {
  const t = (timer ?? "").trim().toLowerCase();
  if (!t) return null;
  const clock = t.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (clock) {
    // "HH:MM:SS" when three groups, otherwise "MM:SS".
    const mins = clock[3]
      ? Number(clock[1]) * 60 + Number(clock[2]) + Number(clock[3]) / 60
      : Number(clock[1]) + Number(clock[2]) / 60;
    return mins > 0 ? Math.round(mins * 100) / 100 : null;
  }
  const tf = t.toUpperCase().replace(/\s/g, "").match(/^(M|H|D)(\d+)$/);
  if (tf) {
    const n = Number(tf[2]);
    return tf[1] === "M" ? n : tf[1] === "H" ? n * 60 : n * 1440;
  }
  const num = t.match(/([\d.]+)\s*(h|hour|hr|m|min|minute|s|sec|second)/);
  if (num) {
    const n = Number(num[1]);
    const u = num[2];
    if (!Number.isFinite(n) || n <= 0) return null;
    if (u.startsWith("h")) return n * 60;
    if (u.startsWith("s")) return Math.round((n / 60) * 100) / 100;
    return n;
  }
  return null;
}

/** Human label for a detected platform timer, e.g. 5 -> "5 mins". */
export function formatBinaryTimer(minutes: number) {
  if (minutes < 1) return `${Math.round(minutes * 60)} secs`;
  if (minutes < 60) return `${Math.round(minutes)} min${Math.round(minutes) === 1 ? "" : "s"}`;
  const h = minutes / 60;
  const rounded = Math.round(h * 10) / 10;
  return `${rounded} hour${rounded === 1 ? "" : "s"}`;
}

/**
 * Single source of truth for what a binary result is allowed to print as its
 * expiry: always whole minutes, never seconds, never below the 3-minute floor.
 * Applied to platform-detected timers too — a 30s or 1m Quotex timer is raised
 * to 3 mins rather than leaking through.
 */
export function normalizeBinaryExpiryLabel(label?: string | null, timeframe?: string | null) {
  const parsed = parseBinaryTimerMinutes(label);
  const mins = parsed ?? parseBinaryTimerMinutes(binaryExpiryLabel(timeframe)) ?? MIN_BINARY_EXPIRY_MINUTES;
  const whole = Math.max(MIN_BINARY_EXPIRY_MINUTES, Math.ceil(mins));
  return formatBinaryTimer(whole);
}

/**
 * Chart timeframe the AI should read for a given platform expiry timer.
 * A 1-minute contract is decided on M1 candles; a 2-hour contract on H1.
 */
export function timeframeForBinaryTimer(minutes: number) {
  if (minutes <= 1) return "M1";
  if (minutes <= 3) return "M1";
  if (minutes <= 7) return "M5";
  if (minutes <= 20) return "M15";
  if (minutes <= 45) return "M30";
  if (minutes <= 180) return "H1";
  if (minutes <= 720) return "H4";
  return "D1";
}

/** Flat fee charged when the AI verdict is WAIT (no actionable signal). */
export const WAIT_REVIEW_FEE = 15;

/** User-facing wording whenever the flat review fee is applied. */
export const REVIEW_FEE_NOTE = `${WAIT_REVIEW_FEE} CR charged for analysis — remaining credits refunded.`;

/**
 * Formats an honest customer-facing banner for partial review-fee settlements,
 * reflecting the exact restored credit count and any non-restorable subscription
 * portion (daily cap or expired/rolled-over allowance).
 */
export function formatPartialWaitRefundBanner(data: Record<string, any> | null | undefined): {
  show: boolean;
  tone: "primary" | "warning";
  message: string;
} {
  if (!data || typeof data !== "object") {
    return { show: false, tone: "primary", message: "" };
  }
  const refunded = Math.max(0, Number(data.refunded_credits ?? 0) || 0);
  const charged = Math.max(0, Number(data.charged_credits ?? WAIT_REVIEW_FEE) || 0);
  const nonRestorable = Math.max(0, Number((data as any).refund_non_restorable_credits ?? 0) || 0);
  const status = typeof (data as any).partial_refund_status === "string" ? (data as any).partial_refund_status : "";
  const isLowClarity = Boolean((data as any).low_clarity_refund);
  const isBinary = data.mode === "binary";

  if (refunded <= 0 && nonRestorable <= 0) {
    return { show: false, tone: "primary", message: "" };
  }

  const reasonSuffix =
    status === "partial_sub_capped"
      ? "your daily subscription allowance is already at its cap"
      : "your subscription period expired or rolled over";

  if (refunded <= 0 && nonRestorable > 0) {
    return {
      show: true,
      tone: "warning",
      message: `${WAIT_REVIEW_FEE} CR review fee applies, and ${nonRestorable} CR from the subscription portion could not be restored because ${reasonSuffix}.`,
    };
  }

  if (nonRestorable > 0) {
    return {
      show: true,
      tone: "warning",
      message: `${refunded} CR refunded to your balance (${nonRestorable} CR from subscription could not be restored because ${reasonSuffix}; ${charged} CR net charged).`,
    };
  }

  const prefix = isLowClarity
    ? "Your chart was unclear — "
    : isBinary
      ? "No directional edge on this chart. "
      : "";
  const suffix = isLowClarity ? " Try uploading a cleaner screenshot." : "";
  const walletPart = Number((data as any).partial_refund_wallet_credits ?? 0);
  const subPart = Number((data as any).partial_refund_subscription_credits ?? 0);
  const splitNote =
    walletPart > 0 && subPart > 0
      ? ` (${walletPart} CR wallet, ${subPart} CR subscription)`
      : "";
  const note =
    charged === WAIT_REVIEW_FEE && !splitNote
      ? `${WAIT_REVIEW_FEE} CR charged for analysis — ${refunded} CR refunded.`
      : `${charged} CR charged for analysis — ${refunded} CR refunded${splitNote}.`;

  return {
    show: true,
    tone: isLowClarity || isBinary ? "warning" : "primary",
    message: `${prefix}${note}${suffix}`,
  };
}

/**
 * Flat fee for a "I'm already in a trade" management check. Entry scans run the
 * full 5-gate engine (60–200 CR); a management check is a lighter pass on an
 * existing position, so it is priced as a flat 40 CR regardless of trade type.
 */
export const MANAGEMENT_SCAN_FEE = 40;

/**
 * Discounted continuation fee when following up in Trade Management within
 * 30 minutes of a paid 15 CR existing-position advisory for the same chart.
 * 15 CR review fee + 25 CR continuation = 40 CR combined.
 */
export const MANAGEMENT_CONTINUATION_FEE = 25;

/** Eligibility window (30 minutes) for a paid 25 CR Trade Management continuation. */
export const MANAGEMENT_CONTINUATION_WINDOW_MS = 30 * 60_000;

export type OpenPosition = {
  direction: "Buy" | "Sell";
  entry: number;
  sl?: number | null;
  tp?: number | null;
  lot_size?: number | null;
};

/**
 * Broker symbols carry platform/account suffixes and prefixes: "EURNZDm",
 * "XAUUSDm", "EURUSD.a", "GBPUSD_ecn", "#EURUSD", "EURUSD-5". MT4 and MT5
 * feeds often differ for the same instrument, so every place that reasons
 * about an instrument normalizes through here first.
 */
export function normalizePair(pair?: string | null) {
  if (!pair) return "";
  let s = pair.trim().toUpperCase();
  s = s.replace(/[^A-Z0-9]/g, ""); // strip . _ - / # spaces
  // Gold/silver aliases some brokers use.
  s = s.replace(/^GOLD$/, "XAUUSD").replace(/^SILVER$/, "XAGUSD");
  // FX/metal pair with a trailing broker tag: EURNZDM, XAUUSDMICRO, EURUSD5.
  const m = s.match(/^([A-Z]{6})[A-Z0-9]{0,6}$/);
  if (m?.[1]) return m[1];
  return s;
}

/** Base / quote currency of a normalized 6-letter FX or metal symbol. */
export function pairCurrencies(pair?: string | null) {
  const s = normalizePair(pair);
  if (!/^[A-Z]{6}$/.test(s)) return { base: null as string | null, quote: null as string | null };
  return { base: s.slice(0, 3), quote: s.slice(3) };
}

const CRYPTO_BASES = ["BTC", "XBT", "ETH", "SOL", "XRP", "ADA", "DOGE", "LTC", "BNB", "AVAX"];

/** True for crypto CFD symbols like BTCUSD / ETHUSDT, which are not 100k-lot FX. */
export function isCryptoSymbol(pair?: string | null) {
  const s = normalizePair(pair);
  return CRYPTO_BASES.some((b) => s.startsWith(b));
}

/**
 * Rough position identity so repeat management scans of the same trade can be
 * compared against each other (the AI's consistency rule).
 */
export function buildPositionKey(
  pair: string,
  direction?: string | null,
  entry?: number | null,
  lot?: number | null,
) {
  if (!pair || typeof entry !== "number" || !Number.isFinite(entry)) return null;
  const dir = (direction || "").trim().toLowerCase() === "sell" ? "sell" : "buy";
  const lotPart = typeof lot === "number" && lot > 0 ? lot.toFixed(2) : "na";
  return `${normalizePair(pair)}|${dir}|${entry}|${lotPart}`;
}

export const ACTIONABLE_BIASES = [
  "buy",
  "strong buy",
  "lean buy",
  "sell",
  "strong sell",
  "lean sell",
];

/** Actions that must never be issued while a position is under water. */
export const PROFIT_ONLY_ACTIONS = ["MOVE SL TO BREAKEVEN", "TRAIL SL"];

export type FloatingStatus = "profit" | "loss" | "flat" | "unknown";

/**
 * Typical round-trip broker cost (spread + commission) expressed in pips.
 * Anything inside this band is NOT a real profit: the raw mid-price pips can
 * read positive while the broker's dollar P&L is still negative.
 */
export function defaultSpreadPips(pair: string) {
  const p = normalizePair(pair);
  const majors = ["EURUSD", "GBPUSD", "USDJPY", "USDCHF", "AUDUSD", "USDCAD", "NZDUSD"];
  if (majors.includes(p)) return 1.5;
  if (p === "XAUUSD") return 3;
  return 3; // crosses, exotics, metals, indices — wider spreads
}

/**
 * Contract size per 1.00 lot, by instrument class — NOT one global constant.
 * FX = 100,000 base units; gold = 100 oz; silver = 5,000 oz; crypto/stock
 * CFDs = 1 unit. MT4 and MT5 use the same standard-lot conventions, so this
 * is platform independent; only the symbol suffix differs, and that is
 * stripped by normalizePair first.
 */
export function contractSize(pair: string, market?: string | null) {
  const m = (market || "").toLowerCase();
  const p = normalizePair(pair);
  if (p.startsWith("XAU")) return 100;
  if (p.startsWith("XAG")) return 5_000;
  if (p.startsWith("XPT") || p.startsWith("XPD")) return 100;
  if (isCryptoSymbol(p)) return 1;
  if (m.includes("crypto") || m.includes("stock") || m.includes("share") || m.includes("ind"))
    return 1;
  if (!/^[A-Z]{6}$/.test(p)) return 1; // indices / unknown CFD symbols
  return 100_000;
}

/**
 * Gross floating cash for a position, in the pair's QUOTE currency.
 * This is price math only — it excludes spread, commission and swap, and it is
 * not converted to the account currency, so it can differ from the broker's
 * figure. Always label it as an estimate.
 */
export function estimateFloatingCash(args: {
  pair: string;
  market?: string | null;
  signedMove: number | null;
  lotSize?: number | null;
  /** Account denomination from the user's trading profile (never assumed USD). */
  accountCurrency?: string | null;
  /** Needed to convert quote -> account when the account currency is the pair's base. */
  currentPrice?: number | null;
  /**
   * Live quote-currency -> account-currency rate, when one could be fetched.
   * Null/undefined means fall back to reporting gross in the quote currency.
   */
  quoteToAccountRate?: number | null;
}): {
  amount: number;
  currency: string | null;
  /** True when the figure is in the user's account currency, not the quote currency. */
  inAccountCurrency: boolean;
  accountCurrency: string | null;
  /** True when a live FX rate was applied (figure is approximate). */
  converted: boolean;
} | null {
  const { pair, market, signedMove, lotSize, currentPrice } = args;
  if (typeof signedMove !== "number" || !Number.isFinite(signedMove)) return null;
  if (typeof lotSize !== "number" || !Number.isFinite(lotSize) || lotSize <= 0) return null;
  const raw = signedMove * lotSize * contractSize(pair, market);
  const { base, quote } = pairCurrencies(pair);
  const acct = (args.accountCurrency || "").trim().toUpperCase() || null;
  const round = (n: number) => Math.round(n * 100) / 100;
  // Quote currency already matches the account — no conversion needed.
  if (acct && quote && acct === quote) {
    return {
      amount: round(raw),
      currency: acct,
      inAccountCurrency: true,
      accountCurrency: acct,
      converted: false,
    };
  }
  // Account currency is the pair's base: the pair itself gives the rate.
  if (
    acct &&
    base &&
    acct === base &&
    typeof currentPrice === "number" &&
    Number.isFinite(currentPrice) &&
    currentPrice > 0
  ) {
    return {
      amount: round(raw / currentPrice),
      currency: acct,
      inAccountCurrency: true,
      accountCurrency: acct,
      converted: true,
    };
  }
  // Live rate feed (quote -> account), e.g. NZD -> USD for EURNZD on a USD account.
  const rate = args.quoteToAccountRate;
  if (acct && quote && typeof rate === "number" && Number.isFinite(rate) && rate > 0) {
    return {
      amount: round(raw * rate),
      currency: acct,
      inAccountCurrency: true,
      accountCurrency: acct,
      converted: true,
    };
  }
  // No derivable rate from this chart alone — report gross in the quote currency.
  return {
    amount: round(raw),
    currency: quote,
    inAccountCurrency: false,
    accountCurrency: acct,
    converted: false,
  };
}

/** Pip size for a pair — JPY crosses quote to 3 decimals, most FX to 5. */
export function pipSize(pair: string, price: number) {
  const p = normalizePair(pair);
  if (p.startsWith("XAU")) return 0.1; // gold quotes to 2dp; 1 pip = 0.1
  if (p.startsWith("XAG")) return 0.01;
  if (isCryptoSymbol(p) || !/^[A-Z]{6}$/.test(p)) return price >= 100 ? 1 : 0.01;
  if (p.includes("JPY")) return 0.01;
  if (price >= 1000) return 1; // indices, BTC-style instruments
  if (price >= 100) return 0.1;
  return 0.0001;
}

/**
 * Direction-aware floating result. A Sell only profits when price is BELOW
 * entry; a Buy only when price is ABOVE entry. This is the single source of
 * truth the app trusts — never a model-supplied floating P&L string.
 */
export function evaluateFloating(args: {
  pair: string;
  direction?: string | null;
  entry?: number | null;
  currentPrice?: number | null;
  /** Round-trip cost allowance in pips; defaults per instrument. */
  spreadPips?: number | null;
}): {
  status: FloatingStatus;
  pips: number | null;
  signedMove: number | null;
  withinCostBand: boolean;
} {
  const { pair, direction, entry, currentPrice } = args;
  if (
    typeof entry !== "number" ||
    !Number.isFinite(entry) ||
    typeof currentPrice !== "number" ||
    !Number.isFinite(currentPrice) ||
    !direction
  ) {
    return { status: "unknown", pips: null, signedMove: null, withinCostBand: false };
  }
  const isSell = direction.trim().toLowerCase().startsWith("s");
  const signedMove = isSell ? entry - currentPrice : currentPrice - entry;
  const size = pipSize(pair, entry);
  const pips = Math.round((signedMove / size) * 10) / 10;
  const costPips =
    typeof args.spreadPips === "number" && Number.isFinite(args.spreadPips) && args.spreadPips >= 0
      ? args.spreadPips
      : defaultSpreadPips(pair);
  // Inside the cost band the raw pips are meaningless — the broker's dollar
  // P&L is very likely still negative, so never call it profit.
  const withinCostBand = Math.abs(pips) <= costPips;
  const status: FloatingStatus = withinCostBand ? "flat" : signedMove > 0 ? "profit" : "loss";
  return { status, pips, signedMove, withinCostBand };
}

/**
 * A bias is actionable when it points a direction the app can show levels for.
 * "WAIT", "Neutral" and the "Weak Lean ..." biases are never actionable — the
 * master prompt keeps entry/SL/TP null for those (conditional entry only).
 */
export function isActionableBias(bias?: string | null) {
  if (!bias) return false;
  return ACTIONABLE_BIASES.includes(bias.trim().toLowerCase().replace(/\s+/g, " "));
}

/* ------------------------------------------------------------------ */
/* Section 5B — Risk profile modes (sizing only)                       */
/* ------------------------------------------------------------------ */

export const RISK_PROFILES = ["Safe", "Balanced", "Aggressive", "Custom"] as const;
export type RiskProfile = (typeof RISK_PROFILES)[number];

/** Multiplier applied on top of the baseline configured risk %. */
export const RISK_PROFILE_MULTIPLIER: Record<RiskProfile, number> = {
  Safe: 0.5,
  Balanced: 1,
  Aggressive: 1.5,
  Custom: 1,
};

export const AGGRESSIVE_CAP_FLAG =
  "Elevated risk mode limited by account drawdown safeguards.";

export function normalizeRiskProfile(v?: string | null): RiskProfile {
  const s = String(v ?? "").trim().toLowerCase();
  if (s === "safe") return "Safe";
  if (s === "aggressive") return "Aggressive";
  if (s === "custom") return "Custom";
  return "Balanced";
}

/**
 * Circuit breaker: 3+ consecutive losses today, or DAILY drawdown within 80% of
 * configured max daily drawdown (never comparing overall drawdown against daily DD),
 * downgrades to Safe sizing (0.5x) transparently for this scan.
 */
export function resolveRiskProfile(args: {
  requested?: string | null;
  consecutiveLossesToday?: number | null;
  /** Daily realized loss % today (preferred). Falls back to currentDrawdownPct only when dailyDrawdownPct is omitted. */
  dailyDrawdownPct?: number | null;
  currentDrawdownPct?: number | null;
  maxDailyDrawdownPct?: number | null;
}): { requested: RiskProfile; applied: RiskProfile; autoDowngraded: boolean; note: string | null } {
  const requested = normalizeRiskProfile(args.requested);
  const losses = Number(args.consecutiveLossesToday ?? 0);
  const dailyDd = Number(args.dailyDrawdownPct ?? args.currentDrawdownPct ?? 0);
  const maxDd = Number(args.maxDailyDrawdownPct ?? 0);
  const nearDailyDd = maxDd > 0 && Number.isFinite(dailyDd) && dailyDd >= maxDd * 0.8;
  const trip = (Number.isFinite(losses) && losses >= 3) || nearDailyDd;
  if (!trip || requested === "Safe") {
    return { requested, applied: requested, autoDowngraded: false, note: null };
  }
  const reason =
    Number.isFinite(losses) && losses >= 3
      ? `${losses}+ consecutive losses today`
      : `daily drawdown (${dailyDd.toFixed(1)}%) approaching daily limit (${maxDd}%)`;
  return {
    requested,
    applied: "Safe",
    autoDowngraded: true,
    note: `Protection downgrade to Safe (0.5x): ${reason}. Requested mode was ${requested}.`,
  };
}
